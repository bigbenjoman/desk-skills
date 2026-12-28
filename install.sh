#!/usr/bin/env bash
# Installs the desk-* Claude Code skills and the environment they expect, once per machine.
# Per-repo settings are not written here: run /desk-setup inside each repo.
#
#   ./install.sh           asks before settings.json, plugins, a foreign desk-jira, the Playwright patch
#   ./install.sh --yes     accepts those prompts too, except large downloads (scripted re-install)
#   ./install.sh --check   reports dependencies and any skill ~/.claude/skills cannot reach, changes nothing; exit 1 if a required tool is missing
#   ./install.sh --any-branch   installs a checkout that is off the default branch or behind origin
#   ./install.sh --rollback     makes the release before the current one current, installs nothing
#   ./install.sh --uninstall    stops the desk app's server and its pty daemon, removes their launchd
#                               jobs and Desk.app, nothing else (--uninstall-ui is the same)
#   ./install.sh --accept=<id,...> --decline=<id,...>   answers the prompts named, with or without a
#                               terminal; each prompt's id is shown in the Skipped list (and below)
#
# Installs nothing from a checkout off the default branch or behind origin's (fetched first), or
# when that cannot be checked, unless given --any-branch. Installs the checkout's last commit, from a
# clean clone in ~/.claude/desk/src: changes not committed are never installed.
#
# desk's scripts and templates go into ~/.claude/desk/releases/<commit>/, which goes live in one step
# (~/.claude/desk/current, which ~/.claude/desk/bin and /templates link through); the newest three are kept.
#
# Safe to re-run. desk-owned files (the skills, ~/.claude/desk/bin, desk-env, desk-q and desk-jira in
# ~/.local/bin, the hook script) are written without asking and listed at the end; a copy you edited
# is backed up first. Repo configs under ~/.config/desk/repos are never touched, apart from dropping
# retired allow rules /desk-setup recorded (backed up first). settings.json is backed up before it
# is touched.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TS="$(date +%Y%m%d-%H%M%S)"
CLAUDE_DIR="$HOME/.claude"
AGENTS="$HOME/.agents/skills"
SKILLS_LINK="$CLAUDE_DIR/skills"
DESKDIR="$CLAUDE_DIR/desk"
PRISTINE="$HOME/.agents/.desk-pristine"   # what the last install wrote, to tell your edits from ours
BACKUP="$HOME/.agents/desk-backup/$TS"
CONFIG_ROOT="${DESK_CONFIG_ROOT:-$HOME/.config/desk}"
SETTINGS="$CLAUDE_DIR/settings.json"
HOOK="$CLAUDE_DIR/hooks/deny-ai-attribution.py"
PROFILE_DIR="$HOME/.cache/ms-playwright-mcp/desk-profile"
# The playwright @playwright/mcp depends on, so desk's uploader and the MCP drive one Chromium build.
# Taken from @playwright/mcp 0.0.83, which pins this alpha prerelease: the two move together.
PLAYWRIGHT_VERSION="1.64.0-alpha-1790635538000"
PLAYWRIGHT_MCP_VERSION="0.0.83"

# No playwright plugin: Claude's browser is desk's own user-level server (the Playwright MCP section).
PLUGINS="vercel@claude-plugins-official superpowers@claude-plugins-official frontend-design@claude-plugins-official code-review@claude-plugins-official code-simplifier@claude-plugins-official codex@openai-codex"

YES=0
ACCEPT=""
DECLINE=""
# Each prompt's id, for --accept and --decline. skill-<name> is the question about a skill folder of
# your own in the way of skill <name>.
PROMPT_IDS="codex-call retire-skills desk-jira hook-script hook-attribution hook-update-notice hook-handoff compaction gh-shim-env deny-rules plugins playwright-mcp playwright-plugin-off skill-listing statusline"
CHECK_ONLY=0
ANY_BRANCH=0
ROLLBACK=0
UNINSTALL_UI=0
for arg in "$@"; do
  case "$arg" in
    -y|--yes) YES=1 ;;
    --check) CHECK_ONLY=1 ;;
    --any-branch) ANY_BRANCH=1 ;;
    --rollback) ROLLBACK=1 ;;
    --uninstall|--uninstall-ui) UNINSTALL_UI=1 ;;
    --accept=*) ACCEPT="$ACCEPT,${arg#--accept=}," ;;
    --decline=*) DECLINE="$DECLINE,${arg#--decline=}," ;;
    -h|--help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; printf '\nPrompt ids: %s\n' "$PROMPT_IDS skill-<name>"; exit 0 ;;
    *) echo "unknown option: $arg (try --help)" >&2; exit 2 ;;
  esac
done

# refresh_pristine <from> — for each release file read from stdin (bin/<script>, templates/<path>),
# makes its pristine copy <from>'s, so the next install reads only your own edits as edits
refresh_pristine() {
  local rel
  while IFS= read -r rel; do
    [ -f "$1/$rel" ] || continue
    mkdir -p "$(dirname "$PRISTINE/${DESKDIR#"$HOME"/}/$rel")"
    cp "$1/$rel" "$PRISTINE/${DESKDIR#"$HOME"/}/$rel"
  done
}

# After a rollback to a release older than the desk-ui server (or its pty daemon), its launchd job
# would restart a script that is no longer there every few seconds: unload it and remove its plist, as
# --uninstall-ui does.
ui_after_rollback() {
  local pair label script what plist
  for pair in "ui desk-ui.mjs desk-ui server" "ptyd desk-ptyd.mjs pty daemon"; do
    label="${pair%% *}"; script="${pair#* }"; what="${script#* }"; script="${script%% *}"
    plist="$HOME/Library/LaunchAgents/com.desk-skills.$label.plist"
    [ -f "$DESKDIR/bin/$script" ] && continue
    [ -f "$plist" ] || continue
    # Not loaded (a failed bootstrap, a port clash, an ssh session) fails the bootout; the plist still goes.
    launchctl bootout "gui/$(id -u)/com.desk-skills.$label" >/dev/null 2>&1 || true
    rm -f "$plist"
    echo "  ${script%.mjs}: removed com.desk-skills.$label: the release now current has no $what"
  done
}

# --rollback touches only ~/.claude/desk/current, installed.json and the pristine copies, which then
# hold the release now current. Then it moves what runs onto it.
if [ "$ROLLBACK" = 1 ]; then
  if [ ! -f "$DESKDIR/bin/installed.mjs" ]; then echo "nothing rolled back: no desk is installed in $DESKDIR" >&2; exit 1; fi
  DESK_HOME="$DESKDIR" node "$DESKDIR/bin/installed.mjs" rollback || exit 1
  if [ -f "$DESKDIR/current/release-files" ]; then refresh_pristine "$DESKDIR/current" < "$DESKDIR/current/release-files"; fi
  DESK_HOME="$DESKDIR" node "$DESKDIR/bin/installed.mjs" restart | sed 's/^/  /'
  ui_after_rollback
  exit 0
fi

# --uninstall-ui unloads the desk-ui server's and the pty daemon's launchd jobs, removes their plists,
# node-pty (~/.claude/desk/ptyd), ~/Applications/Desk.app and the app build (~/.claude/desk/ui).
# No queue or state file changes.
if [ "$UNINSTALL_UI" = 1 ]; then
  rc=0
  DESK_HOME="$DESKDIR" node "$SRC/desk/bin/desk-ui.mjs" uninstall || rc=$?
  DESK_HOME="$DESKDIR" node "$SRC/desk/bin/desk-ptyd.mjs" uninstall || rc=$?
  DESK_HOME="$DESKDIR" node "$SRC/desk/bin/desk-app.mjs" uninstall || rc=$?
  exit $rc
fi

case "$(uname -s)" in
  Darwin) OS=mac ;;
  Linux) OS=linux; grep -qi microsoft /proc/version 2>/dev/null && OS=wsl ;;
  *) OS=other ;;
esac

MISSING=0
WARNINGS=0
section() { printf '\n== %s\n' "$1"; }
ok()      { printf '  ok    %s\n' "$1"; }
warn()    { printf '  WARN  %s\n' "$1"; WARNINGS=$((WARNINGS + 1)); }
bad()     { printf '  MISS  %s\n' "$1"; MISSING=$((MISSING + 1)); }
note()    { printf '        %s\n' "$1"; }
has()     { command -v "$1" >/dev/null 2>&1; }
WROTE=""
RUNNING=""   # what installed.mjs restart said about running merge drivers and supervisor agents
wrote()   { WROTE="$WROTE        $1
"; }
# retired local CI runner: Tart's copy of its VM and of the Ubuntu image the VM was cloned from.
# Sets RUNNER_TART_GONE to the names deleted; one still listed after its delete is a warning.
purge_runner_tart() {
  RUNNER_TART_GONE=""
  has tart || return 0
  local n
  for n in $(tart list 2>/dev/null | awk '($1 == "local" && $2 == "desk-runner") || ($1 == "OCI" && $2 ~ /^ghcr\.io\/cirruslabs\/ubuntu[:@]/) { print $2 }'); do
    if tart delete "$n" >/dev/null 2>&1; then RUNNER_TART_GONE="$RUNNER_TART_GONE $n"
    elif tart list 2>/dev/null | awk -v n="$n" '$2 == n { f = 1 } END { exit !f }'; then
      warn "the retired local CI runner's Tart image $n was not deleted: tart delete $n"
    fi
  done
}
# end retired local CI runner
# resolved <path> — the physical directory a path lands on, empty if it lands nowhere
resolved() { (cd -P "$1" 2>/dev/null && pwd) || true; }
SETTINGS_BACKED_UP=""
backup_settings() {
  [ -n "$SETTINGS_BACKED_UP" ] && return 0
  if [ -f "$SETTINGS" ]; then cp -p "$SETTINGS" "$SETTINGS.bak-desk-$TS"; note "backup: $SETTINGS.bak-desk-$TS"; fi
  SETTINGS_BACKED_UP=1
}
show_err() { printf '%s\n' "$1" | tail -n 6 | sed 's/^/        | /'; }
# Every JSON write below execs this: it replaces the file a path resolves to (a symlinked
# settings.json stays a symlink), from a temp file beside it that carries the file's mode.
DESK_WRITE_JSON_PY="$(cat <<'PY'
import json, os, shutil, tempfile
def write_json(path, data):
    real = os.path.realpath(path)
    folder = os.path.dirname(real)
    os.makedirs(folder, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".desk-", suffix=".tmp", dir=folder)
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
            f.write("\n")
        if os.path.exists(real):
            shutil.copymode(real, tmp)
        else:
            mask = os.umask(0)
            os.umask(mask)
            os.chmod(tmp, 0o666 & ~mask)
        os.replace(tmp, real)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
PY
)"
export DESK_WRITE_JSON_PY
pick()    { if [ "$OS" = mac ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }

# check_links — every skill this installs must be reachable as ~/.claude/skills/<name>/SKILL.md, or
# Claude Code says "Unknown skill". The loops below link each one, yet on 2026-09-28 three were found
# unlinked, cause never reproduced, and nothing noticed; so the result is checked, not assumed.
# Read-only: `skills-upstream links` names each gap and its one-line fix. A gap is a WARN, like the
# unusable ~/.claude/skills case in "Skills": every other skill still works.
check_links() {
  section "Skill links  ~/.claude/skills -> ~/.agents/skills"
  if ! has python3 || [ ! -f "$SRC/vendor/sources.json" ]; then note "python3 or vendor/sources.json missing; not checked"; return 0; fi
  local out rc=0
  out="$(python3 "$SRC/bin/skills-upstream" links 2>&1)" || rc=$?
  if [ "$rc" = 0 ]; then
    ok "$(printf '%s\n' "$out" | tail -n 1)"
  else
    printf '%s\n' "$out" | sed '$d' | sed 's/^/        /'
    warn "$(printf '%s\n' "$out" | tail -n 1)"
  fi
}

# stdin as well as /dev/tty: `./install.sh </dev/null` (as /desk-update runs it) skips every prompt
# even when the process still has a controlling terminal.
have_tty() { [ -t 0 ] && { : </dev/tty; } 2>/dev/null; }

# Every prompt skipped for want of a terminal, listed at the end with the way to apply it.
SKIPPED=""
SKIPPED_N=0
# CLONE is the clean clone desk installs from (the "clean clone" step below). CHECKOUT is the checkout
# the person runs install.sh from, which ~/.claude/desk/source-checkout and every "run this" line name:
# the clone's own run, from that step or the auto-release, keeps the one source-checkout names.
CLONE="$DESKDIR/src"
CHECKOUT="${DESK_INSTALL_CHECKOUT:-$SRC}"
if [ -z "${DESK_INSTALL_CHECKOUT:-}" ] && [ "$(resolved "$SRC")" = "$(resolved "$CLONE")" ]; then
  CHECKOUT="$(cat "$DESKDIR/source-checkout" 2>/dev/null || true)"; CHECKOUT="${CHECKOUT:-$SRC}"
fi
IN_TERMINAL="run in a terminal: cd \"$CHECKOUT\" && ./install.sh"

# PROMPT_ID=<id> confirm "question" [big] [apply]  — big=1 means --yes does not accept it on your
# behalf; apply is the command that does the same thing later, if there is one (otherwise
# `./install.sh --accept=<id>`). --decline=<id>, then --accept=<id>, answer it before --yes or a
# terminal is asked, and a skip names the id.
confirm() {
  local id="${PROMPT_ID:-}"
  if [ -n "$id" ] && [[ "$DECLINE" == *",$id,"* ]]; then printf '  ?     %s [y/N] n (--decline=%s)\n' "$1" "$id"; return 1; fi
  if [ -n "$id" ] && [[ "$ACCEPT" == *",$id,"* ]]; then printf '  ?     %s [y/N] y (--accept=%s)\n' "$1" "$id"; return 0; fi
  if [ "$YES" = 1 ] && [ "${2:-0}" != 1 ]; then printf '  ?     %s [y/N] y (--yes)\n' "$1"; return 0; fi
  if ! have_tty; then
    printf '  skip  %s (no terminal to ask on)\n' "$1"
    local apply="${3:-}"
    [ -n "$apply" ] || apply="${id:+cd \"$CHECKOUT\" && ./install.sh --accept=$id}"
    SKIPPED="$SKIPPED  SKIP  $1${id:+ (--accept=$id)}
        apply: ${apply:-$IN_TERMINAL}
"
    SKIPPED_N=$((SKIPPED_N + 1))
    return 1
  fi
  local reply=""
  printf '  ?     %s [y/N] ' "$1"
  read -r reply </dev/tty || reply=""
  case "$reply" in y|Y|yes|Yes|YES) return 0 ;; *) return 1 ;; esac
}

# need <cmd> <required:1|0> <mac hint> <linux hint> [why]
need() {
  if has "$1"; then ok "$1  ($(command -v "$1"))"; return 0; fi
  local msg
  msg="$1 not found. Install: $(pick "$3" "$4")"
  [ -n "${5:-}" ] && msg="$msg  - $5"
  if [ "$2" = 1 ]; then bad "$msg"; else warn "$msg"; fi
  return 1
}

# node_version_check — warns, without stopping the install, when node is older than Node 24,
# the version desk runs on and CI tests
node_version_check() {
  local v major
  v="$(node --version 2>/dev/null)" || return 0
  major="${v#v}"; major="${major%%.*}"
  case "$major" in ''|*[!0-9]*) return 0 ;; esac
  [ "$major" -ge 24 ] && return 0
  warn "node $v is older than Node 24, the version desk runs on and CI tests. Install Node 24 from your version manager (nvm, fnm, mise) or https://nodejs.org/en/download"
}

# save_edit <src> <dest> — keeps a copy of <dest> if you had edited it since the last install
save_edit() {
  local src="$1" dest="$2" rel pristine
  rel="${dest#"$HOME"/}"
  pristine="$PRISTINE/$rel"
  if [ -f "$dest" ] && ! cmp -s "$src" "$dest"; then
    if [ ! -f "$pristine" ] || ! cmp -s "$dest" "$pristine"; then
      mkdir -p "$(dirname "$BACKUP/$rel")"
      cp -p "$dest" "$BACKUP/$rel"
      note "your edited ~/$rel was saved to $BACKUP/$rel"
      wrote "backup   ~/$rel -> $BACKUP/$rel (your edit)"
    fi
  fi
}

# install_file <src> <dest> — the same, then writes <src> to <dest>
install_file() {
  local src="$1" dest="$2" rel pristine
  rel="${dest#"$HOME"/}"
  pristine="$PRISTINE/$rel"
  save_edit "$src" "$dest"
  mkdir -p "$(dirname "$dest")" "$(dirname "$pristine")"
  # Written beside <dest> and renamed over it, so a script running from the old file keeps its
  # inode; copying the old file first keeps its mode.
  local tmp="$dest.desk-tmp.$$"
  if [ -f "$dest" ]; then cp -p "$dest" "$tmp"; fi
  cp "$src" "$tmp"
  mv -f "$tmp" "$dest"
  cp "$src" "$pristine"
}

# prune_removed <src dir> <dest dir> [" name name "] [<write dir>] — removes each file an earlier install
# put under <dest> (it has a pristine copy) that <src> no longer has, saving it to the backup first if
# you had edited it. A file desk never installed has no pristine copy and is left alone; so is each name
# kept. With <write dir>, the file is removed from there instead, and <dest> is only read.
prune_removed() {
  local src="${1%/}" dest="${2%/}" keep="${3:-}" write="${4:-${2%/}}" rel pristine p sub
  rel="${dest#"$HOME"/}"
  pristine="$PRISTINE/$rel"
  [ -d "$pristine" ] || return 0
  while IFS= read -r p; do
    sub="${p#"$pristine"/}"
    [ -e "$src/$sub" ] && continue
    case "$keep" in *" $sub "*) continue ;; esac
    if [ -f "$dest/$sub" ]; then
      if ! cmp -s "$dest/$sub" "$p"; then
        mkdir -p "$(dirname "$BACKUP/$rel/$sub")"
        cp -p "$dest/$sub" "$BACKUP/$rel/$sub"
        note "your edited ~/$rel/$sub was saved to $BACKUP/$rel/$sub"
        wrote "backup   ~/$rel/$sub -> $BACKUP/$rel/$sub (your edit)"
      fi
      rm -f "$write/$sub"
      ok "removed ~/$rel/$sub (no longer in desk)"
      wrote "removed  ~/$rel/$sub (no longer in desk)"
    fi
    rm -f "$p"
  done < <(find "$pristine" -type f)
}

# Python bytecode is build output, never shipped: not copied, and not counted as an edit.
DIFF_X=(-x __pycache__ -x '*.pyc')
prune_bytecode() { find "$1" \( -name __pycache__ -o -name '*.pyc' \) -prune -exec rm -rf {} + 2>/dev/null || true; }

# install_dir <src dir> <dest dir> — same, for a whole skill directory
install_dir() {
  local src="${1%/}" dest="${2%/}" rel pristine
  rel="${dest#"$HOME"/}"
  pristine="$PRISTINE/$rel"
  if [ -d "$dest" ] && ! diff -rq "${DIFF_X[@]}" "$src" "$dest" >/dev/null 2>&1; then
    if [ ! -d "$pristine" ] || ! diff -rq "${DIFF_X[@]}" "$dest" "$pristine" >/dev/null 2>&1; then
      mkdir -p "$(dirname "$BACKUP/$rel")"
      cp -R "$dest" "$BACKUP/$rel"
      note "your edited ~/$rel was saved to $BACKUP/$rel"
      wrote "backup   ~/$rel -> $BACKUP/$rel (your edit)"
    fi
  fi
  rm -rf "${dest:?}" "${pristine:?}"
  mkdir -p "$(dirname "$dest")" "$(dirname "$pristine")"
  cp -R "$src" "$dest"
  cp -R "$src" "$pristine"
  prune_bytecode "$dest"
  prune_bytecode "$pristine"
}

# Releases: desk's scripts and templates go into $RELEASES/<name>/{bin,templates}, built beside it
# under a dot name and renamed into place whole, then made live by renaming a new `current` link over
# the old one. $DESKDIR/bin and /templates are links through `current`, so every absolute path to them
# keeps working, and a script running from a release keeps its own release's files.
RELEASES="$DESKDIR/releases"
STAGE=""   # the release being built: removed if the install stops before it is complete
trap '[ -z "$STAGE" ] || { rm -rf "$STAGE"; echo "the new release was not completed and is removed; the current release is unchanged" >&2; }' EXIT
# rename_over <from> <to> — one rename(2), so <to> is never missing; it replaces a link, never a folder
rename_over() {
  python3 -c 'import os, sys; os.replace(sys.argv[1], sys.argv[2])' "$1" "$2"
}
# release_files — each file a release holds, relative to it: bin/<script>, bin/<dir>/<module> (the
# modules a script imports from a folder beside it, e.g. bin/pass/) and templates/<path>
release_files() {
  local f
  for f in "$SRC"/desk/bin/* "$SRC"/desk/bin/*/*; do
    [ -f "$f" ] || continue
    case "$f" in *.bak*|*.pyc|*/__pycache__/*) continue ;; esac
    printf 'bin/%s\n' "${f#"$SRC"/desk/bin/}"
  done
  if [ -d "$SRC/desk/templates" ]; then (cd "$SRC/desk/templates" && find . -type f ! -name '*.bak*' | sed 's|^\./|templates/|'); fi
}
# same_release <dir> — <dir> holds this checkout's release files unchanged
same_release() {
  local rel
  while IFS= read -r rel; do cmp -s "$SRC/desk/$rel" "$1/$rel" || return 1; done < <(release_files)
}
# release_name — the commit for a clean checkout; for a dirty one, or a commit whose release folder
# holds other files or is not the current one, the commit and this install's time; for a checkout
# outside git, unversioned-<time>. Only the current release is reused: an older one lacks the files
# of your own the live folder has gained since, which a new release carries.
release_name() {
  local head n
  if ! head="$(git -C "$SRC" rev-parse HEAD 2>/dev/null)"; then n="unversioned-$TS"
  elif [ -z "$(git -C "$SRC" status --porcelain --untracked-files=no 2>/dev/null)" ] \
     && { [ ! -e "$RELEASES/$head" ] || { [ "$(readlink "$DESKDIR/current" 2>/dev/null || true)" = "releases/$head" ] \
                                           && same_release "$RELEASES/$head"; }; }; then
    echo "$head"; return
  else n="$head-$TS"
  fi
  [ ! -e "$RELEASES/$n" ] || n="$n-$$"
  echo "$n"
}
# carry_own <bin|templates> [" name name "] — copies into the release being built each file in the live
# folder desk never installed (no pristine copy, not in this checkout), and each name kept
carry_own() {
  local live="$DESKDIR/$1" keep="${2:-}" p sub
  [ -d "$live" ] || return 0
  while IFS= read -r p; do
    sub="${p#"$live"/}"
    case "$sub" in *.pyc|*__pycache__*|*.desk-tmp.*) continue ;; esac
    case "$keep" in *" $sub "*) ;; *)
      [ -e "$SRC/desk/$1/$sub" ] && continue
      [ -e "$PRISTINE/${live#"$HOME"/}/$sub" ] && continue ;;
    esac
    mkdir -p "$(dirname "$STAGE/$1/$sub")"
    cp -p "$p" "$STAGE/$1/$sub"
  done < <(find -H "$live" -type f)
}
# go_live <name> — makes $RELEASES/<name> current. A real bin or templates folder (an install from
# before releases) is first moved into a release of its own, so it can be rolled back to.
go_live() {
  local d old=""
  for d in bin templates; do
    if [ -d "$DESKDIR/$d" ] && [ ! -L "$DESKDIR/$d" ]; then
      if [ -z "$old" ]; then
        old="$RELEASES/before-releases-$TS"; mkdir -p "$old"
        if [ -f "$DESKDIR/installed.json" ]; then cp -p "$DESKDIR/installed.json" "$old/release.json"; fi
      fi
      mv "$DESKDIR/$d" "$old/$d"
    fi
  done
  # The files desk installed there, as a release built here lists its own.
  if [ -n "$old" ]; then
    (cd "$old" && find bin templates -type f 2>/dev/null || true) | while IFS= read -r p; do
      if [ -e "$PRISTINE/${DESKDIR#"$HOME"/}/$p" ]; then printf '%s\n' "$p"; fi
    done > "$old/release-files"
  fi
  ln -sfn "releases/$1" "$DESKDIR/.current.$$"
  rename_over "$DESKDIR/.current.$$" "$DESKDIR/current"
  for d in bin templates; do
    [ "$(readlink "$DESKDIR/$d" 2>/dev/null || true)" = "current/$d" ] && continue
    ln -sfn "current/$d" "$DESKDIR/.$d.$$"
    rename_over "$DESKDIR/.$d.$$" "$DESKDIR/$d"
  done
  if [ -n "$old" ]; then
    ok "the install from before releases is kept as release ${old##*/}"
    wrote "moved    ~/.claude/desk/bin and templates -> ~/.claude/desk/releases/${old##*/}"
  fi
}
# install_release [" name name "] — the scripts, and beside them the templates a repo commits (dotfiles
# included: undraft.mjs reads review verdicts with the review gate's parser from there, and workers, who
# cannot read this checkout, copy them from there), as a new current release; each name is kept from
# the current one. An edit to the live copy is backed up first, as install_file does.
install_release() {
  local keep="${1:-}" name rel out count=0
  name="$(release_name)"
  local rel_dir="$RELEASES/$name"
  while IFS= read -r rel; do
    save_edit "$SRC/desk/$rel" "$DESKDIR/$rel"
    case "$rel" in bin/*) count=$((count + 1)) ;; esac
  done < <(release_files)
  if [ -d "$rel_dir" ]; then
    note "release $name already holds these files and is current"
  else
    STAGE="$RELEASES/.partial-$name.$$"
    mkdir -p "$STAGE/bin" "$STAGE/templates"
    while IFS= read -r rel; do
      mkdir -p "$(dirname "$STAGE/$rel")"
      cp "$SRC/desk/$rel" "$STAGE/$rel"
    done < <(release_files)
    chmod +x "$STAGE"/bin/* "$STAGE"/bin/gh-shim/gh
    release_files > "$STAGE/release-files"
    carry_own bin "$keep"
    carry_own templates
    mv "$STAGE" "$rel_dir"
    STAGE=""
  fi
  # After the copy, which carries a file desk never installed by its having no pristine copy.
  prune_removed "$SRC/desk/bin" "$DESKDIR/bin" "$keep" "$rel_dir/bin"
  prune_removed "$SRC/desk/templates" "$DESKDIR/templates" "" "$rel_dir/templates"
  go_live "$name"
  if out="$(DESK_HOME="$DESKDIR" node "$rel_dir/bin/installed.mjs" record "$SRC" "$rel_dir" 2>&1)"; then
    ok "installed version ${out%%$'\n'*} (~/.claude/desk/installed.json)"
    # Any further line is installed.mjs saying a move was not recorded for the release watch, or why: a note of its own.
    case "$out" in *$'\n'*) printf '%s\n' "${out#*$'\n'}" | while IFS= read -r l; do note "$l"; done ;; esac
    wrote "version  ~/.claude/desk/installed.json"
  else
    warn "could not record the installed version"; show_err "$out"
  fi
  release_files | refresh_pristine "$SRC/desk"
  ok "$count scripts in release $name, now current (queue.json, workers/ and batch state are never touched)"
  wrote "scripts  ~/.claude/desk/releases/$name ($count), current; ~/.claude/desk/bin and templates link through ~/.claude/desk/current"
  if out="$(DESK_HOME="$DESKDIR" node "$rel_dir/bin/installed.mjs" prune 2>&1)"; then
    [ -z "$out" ] || printf '%s\n' "$out" | while IFS= read -r l; do ok "$l"; done
  else
    warn "could not remove the older releases"; show_err "$out"
  fi
  note "roll back to the release before this one: ./install.sh --rollback"
}

echo "desk-skills installer  ($SRC)"
echo "platform: $OS"

# checkout_problem — why this checkout is not desk's release (empty when it is): the install copies
# whatever SRC holds, so another branch, or a default branch behind origin, puts old or unmerged
# files live. Fetches the default branch first; a check that cannot run is a problem too.
checkout_problem() {
  local def branch behind
  if ! has git || ! git -C "$SRC" rev-parse --git-dir >/dev/null 2>&1; then
    echo "$SRC is not a git checkout, so the branch check could not run"; return
  fi
  def="$(git -C "$SRC" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)"
  def="${def#origin/}"; def="${def:-main}"
  if ! GIT_TERMINAL_PROMPT=0 git -C "$SRC" -c http.lowSpeedLimit=1 -c http.lowSpeedTime=15 \
    fetch -q origin "$def" </dev/null >/dev/null 2>&1 ||
    ! behind="$(git -C "$SRC" rev-list --count "HEAD..refs/remotes/origin/$def" 2>/dev/null)"; then
    echo "could not fetch origin/$def, so the branch check could not run"; return
  fi
  branch="$(git -C "$SRC" branch --show-current 2>/dev/null || true)"
  if [ "$branch" != "$def" ]; then
    echo "$SRC is on ${branch:-a detached HEAD}, not $def, and is $behind commit(s) behind origin/$def"
  elif [ "$behind" != 0 ]; then
    echo "$SRC is on $def but $behind commit(s) behind origin/$def"
  fi
}
# The run the clean clone below re-starts skips the guard: the checkout it came from passed it.
if [ "$CHECK_ONLY" = 0 ] && [ -z "${DESK_INSTALL_CHECKOUT:-}" ]; then
  problem="$(checkout_problem)"
  if [ -n "$problem" ] && [ "$ANY_BRANCH" = 0 ]; then
    printf '\nNothing installed: %s.\n' "$problem" >&2
    printf 'Install desk from its default branch, up to date with origin (git -C "%s" switch <branch> && git -C "%s" pull --ff-only),\nor install this checkout anyway: ./install.sh --any-branch\n' "$SRC" "$SRC" >&2
    exit 3
  fi
  if [ -n "$problem" ]; then warn "installing anyway (--any-branch): $problem"; fi
fi
# end checkout guard

# ---------------------------------------------------------------------------------------------
# Before the clean clone below, so a missing required tool stops the install with nothing copied. The
# clone's re-run skips them: the checkout's run checked them and hands it its warning count.
if [ -n "${DESK_INSTALL_CHECKOUT:-}" ] && [ -n "${DESK_INSTALL_WARNINGS:-}" ]; then
  case "$DESK_INSTALL_WARNINGS" in *[!0-9]*) ;; *) WARNINGS="$DESK_INSTALL_WARNINGS" ;; esac
else
  section "Dependencies"

  need curl 1 "ships with macOS" "sudo apt install curl" "desk-jira and the Claude Code installer use it" || true
  need claude 1 "curl -fsSL https://claude.ai/install.sh | bash" "curl -fsSL https://claude.ai/install.sh | bash" || true
  need git 1 "xcode-select --install" "sudo apt install git" || true
  need jq 1 "brew install jq" "sudo apt install jq" || true
  need python3 1 "brew install python" "sudo apt install python3" || true
  if need node 1 "brew install node, or Node 24 from your version manager (nvm, fnm, mise)" \
    "Node 24 from your version manager (nvm, fnm, mise) or https://nodejs.org/en/download" \
    "the autopilot and clearance scripts are Node"; then
    node_version_check
  fi

  if need gh 1 "brew install gh" "see https://github.com/cli/cli/blob/trunk/docs/install_linux.md"; then
    # Only the active account, the one desk uses: another account's error must not stand in for it.
    # A gh older than --active (Ubuntu 24.04's 2.45) refuses the flag, which is no sign-out: read every
    # account there, as before the flag. desk/bin/health.mjs falls back the same way.
    gh_rc=0; status="$(gh auth status -h github.com --active 2>&1)" || gh_rc=$?
    if [ "$gh_rc" != 0 ] && grep -q -- 'unknown flag: --active' <<< "$status"; then
      gh_rc=0; status="$(gh auth status -h github.com 2>&1)" || gh_rc=$?
    fi
    if [ "$gh_rc" = 0 ]; then
      scopes="$(printf '%s\n' "$status" | sed -n 's/.*Token scopes: //p' | head -n 1)"
      if [ -z "$scopes" ]; then
        warn "gh is signed in but its token scopes are unreadable (fine-grained token or GH_TOKEN?). The skills need repo + workflow."
      else
        for s in repo workflow; do
          case "$scopes" in
            *"'$s'"*) ok "gh token has the $s scope" ;;
            *) warn "gh token lacks '$s'. Run: gh auth refresh -h github.com -s $s"
               [ "$s" = workflow ] && note "without it, updating any PR branch that touches .github/workflows fails, merge and rebase alike" ;;
          esac
        done
      fi
    # Exit 75, the budget exit code: desk's gh wrapper held the read (a refusal hold or an empty bucket,
    # for a background or worker run such as the supervisor's update), so GitHub was never asked and the
    # sign-in is unknown, never signed out. desk/bin/health.mjs reads the held exit the same way.
    elif [ "$gh_rc" = 75 ]; then
      warn "gh's sign-in was not checked: desk's gh wrapper is holding GitHub reads for the API budget. The install goes on."
    # The same rule as desk/bin/health.mjs's ghLimited: change both together.
    elif grep -qi 'rate limit exceeded' <<< "$status" && ! grep -qiE 'HTTP 401|bad credentials' <<< "$status"; then
      # A spent API budget fails auth status on a valid token; the rate_limit endpoint is not counted against it.
      # Both reads may fail (set -e is on): an unreadable reset falls back to "its hourly reset".
      reset="$(gh api rate_limit --hostname github.com --jq .resources.core.reset 2>/dev/null || true)"
      at=""
      case "$reset" in ''|*[!0-9]*) ;; *) at="$(date -r "$reset" '+%H:%M' 2>/dev/null || date -d "@$reset" '+%H:%M' 2>/dev/null || true)" ;; esac
      warn "gh is signed in, but the GitHub API is rate-limited until ${at:-its hourly reset}. The install goes on; gh calls fail until then."
      warn "gh token scopes are unreadable while the API is rate-limited. The skills need repo + workflow."
    else
      bad "gh is not signed in. Run: gh auth login -h github.com -s repo,workflow"
    fi
  fi

  # Some repos pin node and other tools through mise; /desk-setup detects that per repo and writes
  # `mise exec --` as the repo's command prefix, because agent shells often miss mise's PATH injection.
  need mise 0 "brew install mise" "curl https://mise.run | sh" "only for repos that pin tools through mise" || true

  if need codex 0 "brew install --cask codex, or npm i -g @openai/codex" \
      "npm i -g @openai/codex" "cross-vendor refutation in local review and autopilot"; then
    note "codex --version and codex login status pass even on a seat with no usage left; only a real call proves it."
    if [ "$CHECK_ONLY" = 1 ]; then
      note "no real codex call under --check; run ./install.sh without it, or /desk-setup, to make one"
    fi
  fi

  if [ "$OS" = mac ] && ! has flock; then
    note "flock not installed: fine on macOS, where with-lock.sh falls back to an atomic mkdir lock (brew install flock to use flock instead)"
  else
    need flock 0 "brew install flock" "sudo apt install util-linux" "autopilot serialises test suites box-wide with it" || true
  fi
  need lsof 0 "ships with macOS" "sudo apt install lsof" "cleanup and dev find port and worktree owners with it" || true

  if [ "$CHECK_ONLY" = 1 ]; then
    check_links
    printf '\n%s missing, %s warnings. Nothing was changed (--check).\n' "$MISSING" "$WARNINGS"
    [ "$MISSING" = 0 ] && exit 0
    exit 1
  fi
  if [ "$MISSING" -gt 0 ]; then
    printf '\n%s required tool(s) missing. Install them (hints above) and re-run; nothing was changed.\n' "$MISSING"
    exit 1
  fi
fi

# The macOS tests: an install by hand says when they have not passed this commit, and goes on. Desk's own
# release (maintenance.mjs updateDesk) sets DESK_RELEASE_INSTALL and is told nothing; the clone's re-run
# skips this, as the checkout's run said it.
if [ -z "${DESK_INSTALL_CHECKOUT:-}" ] && [ -z "${DESK_RELEASE_INSTALL:-}" ]; then
  if macos="$(DESK_HOME="$DESKDIR" node "$SRC/desk/bin/maintenance.mjs" macos-warning "$SRC" 2>/dev/null)"; then
    if [ -n "$macos" ]; then warn "$macos"; fi
  else
    warn "the macOS tests could not be checked on this commit, which is installed anyway"
  fi
fi
unset DESK_RELEASE_INSTALL   # the merge drivers restarted below would keep it
# end macOS tests

# The clean clone: desk installs from ~/.claude/desk/src, a clone kept at the checkout's committed
# HEAD, so a change left uncommitted in the checkout never reaches the install. Run from a checkout,
# install.sh brings the clone to that commit (cloning it the first time) and re-runs itself from
# there; the auto-release (maintenance.mjs) fast-forwards and installs the clone itself. A folder
# outside git installs as it stands.
# sync_clone — makes $CLONE hold this checkout's committed HEAD, on the same branch (or detached), its
# origin the checkout's origin; prints why it could not
sync_clone() {
  local head branch url out
  head="$(git -C "$SRC" rev-parse --verify -q HEAD 2>/dev/null)" || { echo "$SRC has no commit"; return 1; }
  branch="$(git -C "$SRC" branch --show-current 2>/dev/null || true)"
  if [ ! -e "$CLONE/.git" ]; then
    if [ -e "$CLONE" ] && [ -n "$(ls -A "$CLONE" 2>/dev/null)" ]; then echo "$CLONE is not a git clone"; return 1; fi
    out="$(git clone -q --no-checkout "$SRC" "$CLONE" 2>&1)" || { echo "git clone into $CLONE failed: ${out##*$'\n'}"; return 1; }
  fi
  # the origin URL as configured, so an insteadOf rewrite stays the checkout's own setting
  if url="$(git -C "$SRC" config --get remote.origin.url 2>/dev/null)"; then
    git -C "$CLONE" remote set-url origin "$url" 2>/dev/null || git -C "$CLONE" remote add origin "$url" || { echo "could not set $CLONE's origin"; return 1; }
  fi
  out="$(git -C "$CLONE" fetch -q "$SRC" HEAD 2>&1)" || { echo "git fetch of $SRC's HEAD into $CLONE failed: ${out##*$'\n'}"; return 1; }
  [ "$(git -C "$CLONE" rev-parse FETCH_HEAD 2>/dev/null)" = "$head" ] || { echo "$SRC's HEAD moved while it was fetched"; return 1; }
  # origin's branches as the guard just fetched them, which the installed-version record reads
  git -C "$CLONE" fetch -q "$SRC" '+refs/remotes/origin/*:refs/remotes/origin/*' >/dev/null 2>&1 || true
  if [ -n "$branch" ]; then out="$(git -C "$CLONE" checkout -q -f -B "$branch" "$head" 2>&1)"
  else out="$(git -C "$CLONE" checkout -q -f --detach "$head" 2>&1)"; fi || { echo "git checkout in $CLONE failed: ${out##*$'\n'}"; return 1; }
  git -C "$CLONE" clean -q -fd >/dev/null 2>&1 || true
}
if [ "$CHECK_ONLY" = 0 ] && [ -z "${DESK_INSTALL_CHECKOUT:-}" ] && [ "$(resolved "$SRC")" != "$(resolved "$CLONE")" ] \
   && has git && git -C "$SRC" rev-parse --git-dir >/dev/null 2>&1; then
  if why="$(sync_clone)"; then
    [ -z "$(git -C "$SRC" status --porcelain --untracked-files=no 2>/dev/null)" ] \
      || note "$SRC has uncommitted changes; they are not installed: desk installs its last commit from $CLONE"
    DESK_INSTALL_CHECKOUT="$SRC" DESK_INSTALL_WARNINGS="$WARNINGS" exec "${BASH:-bash}" "$CLONE/install.sh" "$@"
  fi
  if [ "$ANY_BRANCH" = 0 ]; then
    printf '\nNothing installed: %s.\nFix that, or install this checkout as it stands: ./install.sh --any-branch\n' "$why" >&2
    exit 3
  fi
  warn "installing this checkout as it stands (--any-branch): $why"
fi
# end clean clone

# After the clean clone, so the run that prints the "Skipped (no terminal)" summary is the one that asks.
if [ "$CHECK_ONLY" = 0 ] && has codex && PROMPT_ID=codex-call confirm "Make one real codex call to prove it can answer?" 0 \
    "codex exec --sandbox read-only --disable hooks \"Reply with exactly: CODEX_OK\" </dev/null"; then
  if out="$(cd "$SRC" && codex exec --sandbox read-only --disable hooks "Reply with exactly: CODEX_OK" </dev/null 2>&1)" \
      && grep -q CODEX_OK <<< "$out"; then
    ok "codex answered"
  else
    warn "codex did not answer: $(printf '%s' "$out" | tail -n 2 | tr '\n' ' ')"
    note "run 'codex login' and pick the seat you use for this work; 'start a free trial of Plus' means that seat has no plan"
  fi
fi

# ---------------------------------------------------------------------------------------------
section "Skills  -> ~/.agents/skills, linked into ~/.claude/skills"

mkdir -p "$AGENTS"
AGENTS_REAL="$(resolved "$AGENTS")"
[ -e "$SKILLS_LINK" ] || [ -L "$SKILLS_LINK" ] || mkdir -p "$SKILLS_LINK"
# each: one link per skill · same: ~/.claude/skills already IS ~/.agents/skills · none: unusable
LINK_MODE=each
case "$(resolved "$SKILLS_LINK")" in
  "") LINK_MODE=none; warn "your ~/.claude/skills is not a directory (a broken link?); skills installed but not linked" ;;
  "$AGENTS_REAL") LINK_MODE=same; ok "your ~/.claude/skills resolves to ~/.agents/skills; no per-skill links needed" ;;
esac

# skill_kept <name> [<src>] [<own>] — whether to leave a skill folder of the user's own where desk
# would put skill <name>: a real folder at ~/.agents/skills/<name> or ~/.claude/skills/<name>, other
# than <own> (a checkout skill's clone, which is the skill), when desk never installed <name> here (no
# pristine copy). Moving it to the backup is asked, saying whether it differs from <src> (its git
# metadata aside, as a checkout skill's clone has one); declined, or
# with no terminal, it stays (exit 0) and the skill is not installed or linked over it.
skill_kept() {
  local name="$1" src="${2:-}" own="${3:-}" p found="" how=""
  [ -d "$PRISTINE/.agents/skills/$name" ] && return 1
  for p in "$AGENTS/$name" "$SKILLS_LINK/$name"; do
    { [ -d "$p" ] && [ ! -L "$p" ]; } || continue
    [ -n "$own" ] && [ "$(resolved "$p")" = "$(resolved "$own")" ] && continue
    case " $found " in *" ~/${p#"$HOME"/} "*) continue ;; esac
    found="${found:+$found }~/${p#"$HOME"/}"
    if [ -n "$src" ]; then
      if ! diff -rq "${DIFF_X[@]}" -x .git "$src" "$p" >/dev/null 2>&1; then how="it differs from desk's"; elif [ -z "$how" ]; then how="the same as desk's"; fi
    fi
  done
  [ -n "$found" ] || return 1
  note "$found is a skill folder desk did not install (yours, or another tool's)${how:+; $how}"
  PROMPT_ID="skill-$name" confirm "Move your $found to the backup and install desk's $name in its place?" && return 1
  warn "kept your $found; desk's $name is not installed there"
  return 0
}

shipped=" "
count=0
vcount=0
# desk's own skills, then the third-party skills pinned in vendor/ (vendor/sources.json says where
# each came from). Either way ~/.agents/skills/<name> is the ONE real copy and ~/.claude/skills/<name>
# is a link to it; a loose real copy found in ~/.claude/skills is moved to the backup first.
for dir in "$SRC"/skills/desk-*/ "$SRC"/vendor/*/; do
  [ -d "$dir" ] || continue
  name="$(basename "$dir")"
  case "$dir" in "$SRC"/vendor/*) vcount=$((vcount + 1)) ;; *) shipped="$shipped$name " ;; esac
  skill_kept "$name" "$dir" && continue
  install_dir "$dir" "$AGENTS/$name"
  count=$((count + 1))
  if [ "$LINK_MODE" = each ]; then
    link="$SKILLS_LINK/$name"
    target="$(resolved "$AGENTS/$name")"
    if [ -n "$target" ] && [ "$(resolved "$link")" = "$target" ]; then
      :   # already lands on the installed copy (a relative link, or a linked parent)
    else
      if [ -e "$link" ] && [ ! -L "$link" ]; then
        mkdir -p "$BACKUP/.claude/skills"
        mv "$link" "$BACKUP/.claude/skills/$name"
        note "a real directory at ~/.claude/skills/$name was moved to $BACKUP/.claude/skills/"
        wrote "moved    ~/.claude/skills/$name (a real directory) -> $BACKUP/.claude/skills/$name"
      fi
      ln -sfn "$AGENTS/$name" "$link"
    fi
  fi
  ok "$name"
done
# The config template, where /desk-setup reads it to find rows a newer version added.
TEMPLATE="$AGENTS/desk-setup/references/desk-config.template.md"
[ -d "$AGENTS/desk-setup" ] && install_file "$SRC/desk-config.md" "$TEMPLATE"
wrote "skills   ~/.agents/skills/desk-* and $vcount vendored ($count, replaced wholesale)"
wrote "template ~/.agents/skills/desk-setup/references/desk-config.template.md (from desk-config.md)"
wrote "pristine ~/.agents/.desk-pristine (what this install wrote, to tell your edits from ours)"
[ "$LINK_MODE" = each ] && wrote "links    ~/.claude/skills/desk-* -> ~/.agents/skills"

# Stale: a desk-* skill this installer put there (pristine copy, or our link) that no longer ships.
stale=""
for d in "$AGENTS"/desk-*; do
  [ -d "$d" ] || continue
  name="$(basename "$d")"
  case "$shipped" in *" $name "*) continue ;; esac
  if [ -d "$PRISTINE/.agents/skills/$name" ] \
     || { [ "$LINK_MODE" = each ] && [ -L "$SKILLS_LINK/$name" ] \
          && [ "$(resolved "$SKILLS_LINK/$name")" = "$(resolved "$d")" ]; }; then
    stale="$stale $name"
  fi
done
if [ -n "$stale" ]; then
  warn "no longer shipped:$stale"
  if PROMPT_ID=retire-skills confirm "Move the retired skills out of ~/.agents/skills and ~/.claude/skills (kept under $BACKUP)?"; then
    mkdir -p "$BACKUP/.agents/skills"
    for name in $stale; do
      [ "$LINK_MODE" = each ] && [ -L "$SKILLS_LINK/$name" ] && rm -f "$SKILLS_LINK/$name"
      mv "$AGENTS/$name" "$BACKUP/.agents/skills/$name"
      rm -rf "${PRISTINE:?}/.agents/skills/$name"
      ok "retired $name"
      wrote "moved    ~/.agents/skills/$name (retired) -> $BACKUP/.agents/skills/$name"
    done
  fi
fi

# ---------------------------------------------------------------------------------------------
section "Subagents and commands  -> ~/.claude/agents, ~/.claude/commands"

# User-level, so they load in every repo; each one reads the repo it is in (desk config, CLAUDE.md,
# the detected stack). A repo's own .claude/agents/<name>.md takes precedence over these.
# A same-named file this installer did not write (e.g. an older copy from another repo) is backed up
# under $BACKUP before it is replaced, by install_file.
for kind in agents commands; do
  [ -d "$SRC/$kind" ] || continue
  count=0
  for f in "$SRC/$kind"/*.md; do
    [ -f "$f" ] || continue
    install_file "$f" "$CLAUDE_DIR/$kind/$(basename "$f")"
    count=$((count + 1))
  done
  ok "$count $kind"
  wrote "$kind   ~/.claude/$kind ($count; a same-named copy you had is backed up first)"
done

# ---------------------------------------------------------------------------------------------
section "Your own skills  -> git clones in ~/.agents/skills, linked into ~/.claude/skills"

# vendor/sources.json entries of type "checkout" are skills you own: the one real copy is a git clone
# of that skill's repo (no copy in vendor/). This clones what is missing and never pulls; pulling is
# /desk-update's job, after showing what is incoming. A plain folder in the way is moved to the backup.
checkouts="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("\n".join(n+"\t"+e["source"]["repo"]+"\t"+",".join(e["source"].get("subskills",[])) for n,e in d["skills"].items() if e["source"]["type"]=="checkout"))' "$SRC/vendor/sources.json" 2>/dev/null || true)"
# link_skill <name> <real folder>: ~/.agents/skills/<name> and ~/.claude/skills/<name> end up pointing at it
link_skill() {
  local name="$1" real="$2" a="$AGENTS/$1"
  skill_kept "$name" "$real" "$real" && return 0
  if [ "$(resolved "$a")" != "$(resolved "$real")" ]; then
    if [ -e "$a" ] && [ ! -L "$a" ]; then
      mkdir -p "$BACKUP/.agents/skills"; mv "$a" "$BACKUP/.agents/skills/$name"
      wrote "moved    ~/.agents/skills/$name -> $BACKUP/.agents/skills/$name"
    fi
    [ "$real" = "$a" ] || ln -sfn "$real" "$a"
  fi
  if [ "$LINK_MODE" = each ]; then
    local link="$SKILLS_LINK/$name"
    if [ "$(resolved "$link")" != "$(resolved "$real")" ]; then
      if [ -e "$link" ] && [ ! -L "$link" ]; then
        mkdir -p "$BACKUP/.claude/skills"; mv "$link" "$BACKUP/.claude/skills/$name"
        wrote "moved    ~/.claude/skills/$name (a real directory) -> $BACKUP/.claude/skills/$name"
      fi
      ln -sfn "$a" "$link"
    fi
  fi
}
while IFS="$(printf '\t')" read -r name repo subs; do
  [ -n "$name" ] || continue
  if [ -n "$subs" ]; then dest="$HOME/.agents/sources/$name"; else dest="$AGENTS/$name"; fi
  # Is it already the clone? The same exact github.com/owner/repo test `skills-upstream links` and
  # `verify` use, so the three can never disagree. Only a definite no (exit 1) moves a folder aside:
  # if the helper itself fails, leave the folder alone and say so.
  rc=0; python3 "$SRC/bin/skills-upstream" is-clone-of "$dest" "$repo" || rc=$?
  if [ "$rc" = 0 ]; then
    ok "$name (clone of $repo; /desk-update pulls it)"
  elif [ "$rc" != 1 ]; then
    warn "$name: could not tell whether ${dest/#$HOME/~} is a clone of $repo (skills-upstream is-clone-of exit $rc); left alone"
    continue
  else
    if [ -e "$dest" ] && [ ! -L "$dest" ]; then
      mkdir -p "$BACKUP/clones"; mv "$dest" "$BACKUP/clones/$name"
      wrote "moved    ${dest/#$HOME/~} (not a clone of $repo) -> $BACKUP/clones/$name"
    fi
    mkdir -p "$(dirname "$dest")"
    if out="$(gh repo clone "$repo" "$dest" -- -q 2>&1)"; then ok "$name cloned from $repo"; wrote "clone    ${dest/#$HOME/~} <- $repo"
    else warn "could not clone $repo (gh auth? repo access?)"; show_err "$out"; continue; fi
  fi
  if [ -n "$subs" ]; then
    n=0
    for sub in $(printf '%s' "$subs" | tr ',' ' '); do
      [ -f "$dest/$sub/SKILL.md" ] || { warn "$name: $sub has no SKILL.md upstream any more"; continue; }
      link_skill "$(basename "$sub")" "$dest/$sub"; n=$((n + 1))
    done
    ok "$name: $n skills linked from ${dest/#$HOME/~}"
  else
    link_skill "$name" "$dest"
  fi
done <<EOF
$checkouts
EOF

check_links

# ---------------------------------------------------------------------------------------------
section "Autopilot and clearance tooling  -> ~/.claude/desk/bin"

if [ -d "$SRC/desk/bin" ]; then
  # retired local CI runner: its scripts, PATH shim, launchd jobs, state, Tart VM and base image go.
  gone=""; runner_kept=""
  # Its VM runs outside launchd, so only the old tool's down stops it; that has to happen before the tool goes.
  if [ -x "$DESKDIR/bin/desk-runner" ] && command -v tart >/dev/null 2>&1 \
    && ! "$DESKDIR/bin/desk-runner" down </dev/null >/dev/null 2>&1; then
    warn "the local CI runner did not stop: its files stay until ~/.claude/desk/bin/desk-runner down succeeds, then /desk-update"
    runner_kept=" desk-runner runner-slot.sh runner-probe.sh mem-turns.mjs "
  else
    for f in "$DESKDIR"/bin/desk-runner "$DESKDIR"/bin/runner-slot.sh "$DESKDIR"/bin/runner-probe.sh \
      "$DESKDIR"/bin/mem-turns.mjs "$HOME/.local/bin/desk-runner"; do
      [ -e "$f" ] || continue
      rm -f "$f"; gone="$gone ${f/#$HOME/~}"
    done
    for d in "$DESKDIR/runner" "$DESKDIR/memory-turns"; do
      [ -d "$d" ] || continue
      rm -rf "$d"; gone="$gone ${d/#$HOME/~}/"
    done
    # Only a job whose plist is under this HOME is unloaded, so a scratch HOME never touches launchd.
    for label in com.desk-skills.desk-runner com.desk-skills.desk-runner.nightly; do
      plist="$HOME/Library/LaunchAgents/$label.plist"
      [ -e "$plist" ] || continue
      if command -v launchctl >/dev/null 2>&1; then launchctl bootout "gui/$(id -u)/$label" >/dev/null 2>&1 || true; fi
      rm -f "$plist"; gone="$gone $label"
    done
    purge_runner_tart; gone="$gone$RUNNER_TART_GONE"
  fi
  if [ -n "$gone" ]; then
    ok "removed the local CI runner:$gone"
    wrote "removed  local CI runner:$gone"
  fi
  # end retired local CI runner
  install_release "$runner_kept"
  # desk-env on PATH: the skills run `desk-env where` to find the current repo's config. A rollback
  # (--rollback, release-watch) can make current a release from before desk-env-cli.mjs, without
  # rewriting this shim, so it runs desk-env.mjs there.
  mkdir -p "$HOME/.local/bin"
  ENV_SHIM="$(mktemp)"
  printf '#!/usr/bin/env bash\n# Installed by desk-skills install.sh: the per-repo config resolver.\ncli="%s"; [ -f "$cli" ] || cli="%s"\nexec node "$cli" "$@"\n' \
    "$DESKDIR/bin/desk-env-cli.mjs" "$DESKDIR/bin/desk-env.mjs" > "$ENV_SHIM"
  install_file "$ENV_SHIM" "$HOME/.local/bin/desk-env"; rm -f "$ENV_SHIM"
  chmod +x "$HOME/.local/bin/desk-env"
  ok "desk-env -> ~/.local/bin (desk-env where: which repo config applies here)"
  wrote "desk-env ~/.local/bin/desk-env"
  # desk-gh on PATH: `desk-gh read`, the read-only gh api a worker may run.
  GH_SHIM="$(mktemp)"
  printf '#!/usr/bin/env bash\n# Installed by desk-skills install.sh: read-only gh api.\nexec node "%s" "$@"\n' \
    "$DESKDIR/bin/desk-gh.mjs" > "$GH_SHIM"
  install_file "$GH_SHIM" "$HOME/.local/bin/desk-gh"; rm -f "$GH_SHIM"
  chmod +x "$HOME/.local/bin/desk-gh"
  ok "desk-gh -> ~/.local/bin (desk-gh read: a read-only gh api call)"
  wrote "desk-gh  ~/.local/bin/desk-gh"
  # desk-codex on PATH: the one codex command a review runs with the codex lever on.
  CODEX_SHIM="$(mktemp)"
  printf '#!/usr/bin/env bash\n# Installed by desk-skills install.sh: codex review calls, per-role model and effort, timed out.\nexec node "%s" "$@"\n' \
    "$DESKDIR/bin/desk-codex.mjs" > "$CODEX_SHIM"
  install_file "$CODEX_SHIM" "$HOME/.local/bin/desk-codex"; rm -f "$CODEX_SHIM"
  chmod +x "$HOME/.local/bin/desk-codex"
  ok "desk-codex -> ~/.local/bin (desk-codex probe|finder|refuter: codex review calls)"
  wrote "desk-codex ~/.local/bin/desk-codex"
  # desk-q on PATH: every autopilot queue on this computer, to see, reorder and set workers.
  install_file "$SRC/bin/desk-q" "$HOME/.local/bin/desk-q"
  chmod +x "$HOME/.local/bin/desk-q"
  ok "desk-q -> ~/.local/bin (desk-q: every repo's autopilot queue)"
  wrote "desk-q   ~/.local/bin/desk-q"
  # levers and levers-view on PATH: a lever decided or undone by hand, and the Levers data rebuilt.
  for LV in levers levers-view; do
    LV_SHIM="$(mktemp)"
    printf '#!/usr/bin/env bash\n# Installed by desk-skills install.sh: %s.\nexec node "%s" "$@"\n' \
      "$LV" "$DESKDIR/bin/$LV.mjs" > "$LV_SHIM"
    install_file "$LV_SHIM" "$HOME/.local/bin/$LV"; rm -f "$LV_SHIM"
    chmod +x "$HOME/.local/bin/$LV"
  done
  ok "levers, levers-view -> ~/.local/bin (levers decide|undo <repo> <lever>; levers-view build)"
  wrote "levers   ~/.local/bin/levers, ~/.local/bin/levers-view"
  # skills-upstream runs from the person's checkout (vendor/ lives there, and upgrades are committed
  # there), so the shim records where it is.
  UP_SHIM="$(mktemp)"
  printf '#!/usr/bin/env bash\n# Installed by desk-skills install.sh: check and upgrade the pinned third-party skills.\nexec python3 "%s" "$@"\n' \
    "$CHECKOUT/bin/skills-upstream" > "$UP_SHIM"
  install_file "$UP_SHIM" "$HOME/.local/bin/skills-upstream"; rm -f "$UP_SHIM"
  chmod +x "$HOME/.local/bin/skills-upstream"
  printf '%s\n' "$CHECKOUT" > "$DESKDIR/source-checkout"
  ok "skills-upstream -> ~/.local/bin (runs from $CHECKOUT)"
  wrote "shim     ~/.local/bin/skills-upstream, ~/.claude/desk/source-checkout"
else
  note "this checkout ships no desk/bin; skipped"
fi

if [ -f "$SRC/bin/desk-jira" ]; then
  JIRA_DEST="$HOME/.local/bin/desk-jira"
  write_jira=1
  # Ours to refresh silently only if it is what the last install wrote; anything else is asked.
  if [ -e "$JIRA_DEST" ] && ! cmp -s "$SRC/bin/desk-jira" "$JIRA_DEST" \
     && { [ ! -f "$PRISTINE/.local/bin/desk-jira" ] || ! cmp -s "$JIRA_DEST" "$PRISTINE/.local/bin/desk-jira"; }; then
    note "your ~/.local/bin/desk-jira exists and is not the copy this installer last wrote (edited, or another tool's)"
    PROMPT_ID=desk-jira confirm "Replace it with this checkout's desk-jira (yours is backed up first)?" || write_jira=0
  fi
  if [ "$write_jira" = 1 ]; then
    install_file "$SRC/bin/desk-jira" "$JIRA_DEST"
    chmod +x "$JIRA_DEST"
    ok "desk-jira -> ~/.local/bin"
    wrote "desk-jira  ~/.local/bin/desk-jira"
  else
    warn "kept your ~/.local/bin/desk-jira; the skills expect this checkout's commands and flags"
  fi
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) warn "$HOME/.local/bin is not on your PATH; add it or the skills cannot find desk-jira" ;;
  esac
  first="$(command -v desk-jira 2>/dev/null || true)"
  [ -n "$first" ] && [ "$first" != "$JIRA_DEST" ] && warn "a different desk-jira comes first on PATH: $first"
  note "desk-jira is configured per repo by /desk-setup (site in the repo's config, email and token beside it)"
fi

# ---------------------------------------------------------------------------------------------
section "Desk's Playwright  -> ~/.claude/desk/playwright"

# PR image upload and GitHub sign-in run on this one pinned copy in every repo; a repo's own
# Playwright is its e2e tests' and is never read or changed. Its browsers live in browsers/ here, so
# Playwright's own install step, which drops builds no copy in that folder uses any more, prunes only
# this folder and never the shared ms-playwright cache. Installed without asking: /desk-update runs
# this with no terminal, and the uploader cannot run without it. Claude's own browser, the
# @playwright/mcp server, is installed beside it at the version that depends on this Playwright, so
# all three drive the one Chromium in browsers/.
PW_HOME="$DESKDIR/playwright"
PW_MCP_CLI="$PW_HOME/node_modules/@playwright/mcp/cli.js"
PW_PIN="playwright $PLAYWRIGHT_VERSION, @playwright/mcp $PLAYWRIGHT_MCP_VERSION"
if ! has npm; then
  warn "npm not found (it ships with node); desk's Playwright not installed, so PR image upload, github-signin.mjs and Claude's browser cannot run"
elif [ "$(cat "$PW_HOME/version" 2>/dev/null || true)" = "$PW_PIN" ] \
    && [ -f "$PW_HOME/node_modules/playwright/index.mjs" ] && [ -f "$PW_MCP_CLI" ]; then
  ok "$PW_PIN and its Chromium"
else
  note "installing $PW_PIN and its Chromium (a few hundred MB, once per version)"
  rm -f "$PW_HOME/version"
  # The same script CI's tests workflow installs it with.
  if out="$(bash "$SRC/desk/bin/install-playwright.sh" "$PW_HOME" "$PLAYWRIGHT_VERSION" "$PLAYWRIGHT_MCP_VERSION" 2>&1)"; then
    rc=0
  else
    rc=$?
  fi
  if [ "$rc" = 3 ]; then
    warn "npm install of $PW_PIN failed in $PW_HOME; re-run ./install.sh"; show_err "$out"
  elif [ "$rc" = 4 ]; then
    warn "the Chromium download for playwright $PLAYWRIGHT_VERSION failed; re-run ./install.sh"; show_err "$out"
  elif [ "$rc" != 0 ]; then
    warn "installing $PW_PIN in $PW_HOME failed; re-run ./install.sh"; show_err "$out"
  else
    printf '%s\n' "$PW_PIN" > "$PW_HOME/version"
    ok "$PW_PIN and its Chromium; older builds in $PW_HOME/browsers removed"
    wrote "playwright ~/.claude/desk/playwright ($PW_PIN)"
    # npm nests a second copy only when the MCP wants another Playwright: then it has no Chromium here.
    [ -d "$PW_HOME/node_modules/@playwright/mcp/node_modules/playwright-core" ] \
      && warn "@playwright/mcp $PLAYWRIGHT_MCP_VERSION wants a Playwright other than $PLAYWRIGHT_VERSION; set PLAYWRIGHT_VERSION in install.sh to the one it depends on"
  fi
fi

# ---------------------------------------------------------------------------------------------
section "Commit-attribution hook"

write_hook=1
# A hook script desk never installed here (no pristine copy) is another tool's of the same name, and
# can guard a repo desk has no config for yet: asked, as desk-jira is, and kept with no terminal.
if [ -f "$HOOK" ] && ! cmp -s "$SRC/hooks/deny-ai-attribution.py" "$HOOK" && [ ! -f "$PRISTINE/.claude/hooks/deny-ai-attribution.py" ]; then
  note "your ~/.claude/hooks/deny-ai-attribution.py was not installed by desk (another tool's, or your own)"
  note "desk's blocks AI attribution only in a repo whose desk config sets §5 AI attribution to forbidden, so a repo yours guards has none until /desk-setup writes its config"
  PROMPT_ID=hook-script confirm "Replace your ~/.claude/hooks/deny-ai-attribution.py with desk's (yours is backed up first)?" || write_hook=0
fi
if [ "$write_hook" = 1 ]; then
  install_file "$SRC/hooks/deny-ai-attribution.py" "$HOOK"
  chmod +x "$HOOK"
  ok "hook script -> ~/.claude/hooks/deny-ai-attribution.py"
  wrote "hook     ~/.claude/hooks/deny-ai-attribution.py (script only; registering it is asked)"
else
  warn "kept your ~/.claude/hooks/deny-ai-attribution.py; desk's attribution rules do not run until it is replaced"
fi

# register_hook <check|apply> <script name> <command> <timeout> <matcher or ""> <event>...
# Every desk hook in settings.json goes through this. A hook counts as registered on an event when a
# command there contains <script name>; apply adds it to each event that lacks it.
# Exit 0 registered on every event (or applied), 1 missing on one, 2 unreadable settings.json.
register_hook() {
  python3 - "$SETTINGS" "$@" <<'PY'
import json, os, sys
path, mode, name, command, timeout, matcher, events = (
    sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5]), sys.argv[6], sys.argv[7:])
data = {}
if os.path.exists(path):
    try:
        with open(path) as f:
            raw = f.read()
        data = json.loads(raw) if raw.strip() else {}
    except Exception:
        sys.exit(2)
if not isinstance(data, dict):
    sys.exit(2)
hooks = data.setdefault("hooks", {})
missing = [ev for ev in events
           if not any(name in (h.get("command") or "")
                      for e in hooks.get(ev, []) for h in (e.get("hooks") or []))]
if mode == "check" or not missing:
    sys.exit(1 if missing else 0)
entry = {"matcher": matcher} if matcher else {}
entry["hooks"] = [{"type": "command", "command": command, "timeout": timeout}]
for ev in missing:
    hooks.setdefault(ev, []).append(dict(entry))
exec(os.environ["DESK_WRITE_JSON_PY"])
write_json(path, data)
PY
}

settings_hook() { register_hook "$1" deny-ai-attribution.py "python3 \"$HOOK\"" 10 Bash PreToolUse; }
rc=0
# A hook script kept as yours is not desk's to register, nor to describe as desk's: its registration is left as it is.
if [ "$write_hook" = 1 ]; then settings_hook check || rc=$?; else rc=3; fi
case "$rc" in
  3) note "registration left as it is: the hook script there is yours, not desk's" ;;
  0) ok "already registered in ~/.claude/settings.json" ;;
  2) warn "$SETTINGS is not valid JSON; fix it, then re-run to register the hook" ;;
  *)
    note "Registers a PreToolUse(Bash) hook at user level. Aimed at a repo whose desk config sets AI"
    note "attribution to forbidden (judged per subcommand, by the repo it targets): a git commit, merge,"
    note "tag or note message, a gh pr/issue/release or gh api body, or desk-jira text (inline, heredoc"
    note "or file, also inside bash -c or eval) carrying a Co-Authored-By trailer naming Claude or"
    note "Anthropic, Claude-Session, an Anthropic noreply address, a Claude session link, 'Generated with"
    note "Claude Code' or the robot emoji is denied. Other repos are untouched. Other hooks are kept."
    if PROMPT_ID=hook-attribution confirm "Register the attribution hook in ~/.claude/settings.json (backed up first)?"; then
      backup_settings
      if settings_hook apply; then ok "registered"; else warn "could not write ~/.claude/settings.json"; fi
    else
      note "not registered. To do it later, re-run ./install.sh"
    fi
    ;;
esac

# Claude Code's own attribution is a per-repo choice (config §5 AI attribution): /desk-setup
# writes it to the repo's .claude/settings.local.json where the repo forbids it. The hook above
# acts only in repos whose config says `forbidden`, so registering it changes nothing elsewhere.
note "AI attribution is decided per repo by /desk-setup; nothing is changed at user level here"

# Update notice: a SessionStart hook that, at most once a day, says when this checkout has new
# commits upstream. It only notifies; /desk-update shows what changed and installs it.
UPDATE_HOOK="$CLAUDE_DIR/hooks/desk-update-check.sh"
install_file "$SRC/hooks/desk-update-check.sh" "$UPDATE_HOOK"
chmod +x "$UPDATE_HOOK"
wrote "hook     ~/.claude/hooks/desk-update-check.sh (script only; registering it is asked)"
update_hook() { register_hook "$1" desk-update-check.sh "bash \"$UPDATE_HOOK\"" 15 "" SessionStart; }
rc=0; update_hook check || rc=$?
case "$rc" in
  0) ok "update notice already registered (SessionStart)" ;;
  2) warn "$SETTINGS is not valid JSON; fix it, then re-run to register the update notice" ;;
  *)
    note "Registers a SessionStart hook: once a day it fetches this checkout (killed after 5 seconds)"
    note "and, if there are new commits, shows one line telling you to run /desk-update. Nothing is installed."
    if PROMPT_ID=hook-update-notice confirm "Register the update notice in ~/.claude/settings.json (backed up first)?"; then
      backup_settings
      if update_hook apply; then ok "registered"; else warn "could not write ~/.claude/settings.json"; fi
    else
      note "not registered. To do it later, re-run ./install.sh (or answer it in /desk-update)"
    fi
    ;;
esac

# Context handoff: one script on six events. Past config §2 "Handoff at context %" (default 45) the
# session finishes its step and writes .handoffs/<date>.md; after /clear or a compaction the next
# session is told to read it. With CLAUDE_AUTOCOMPACT_PCT_OVERRIDE set, the session compacts on its own
# instead of asking for /clear. On SessionEnd it lists the items queued for an interactive session
# (browser reads) that the session did not take. Silent in repos with no desk config.
HANDOFF_HOOK="$CLAUDE_DIR/hooks/desk-handoff.py"
HANDOFF_EVENTS="UserPromptSubmit PostToolUse Stop SessionStart PreCompact SessionEnd"
install_file "$SRC/hooks/desk-handoff.py" "$HANDOFF_HOOK"
chmod +x "$HANDOFF_HOOK"
wrote "hook     ~/.claude/hooks/desk-handoff.py (script only; registering it is asked)"
# shellcheck disable=SC2086  # HANDOFF_EVENTS is split into one argument per event on purpose
handoff_hook() { register_hook "$1" desk-handoff.py "python3 \"$HANDOFF_HOOK\"" 15 "" $HANDOFF_EVENTS; }
rc=0; handoff_hook check || rc=$?
case "$rc" in
  0) ok "context handoff already registered ($HANDOFF_EVENTS)" ;;
  2) warn "$SETTINGS is not valid JSON; fix it, then re-run to register the context handoff" ;;
  *)
    note "Registers one hook on $HANDOFF_EVENTS. In a repo with a desk config, once the"
    note "context passes §2 'Handoff at context %' (default 45, 0 turns it off; a 1M window has its own row) it asks the session to"
    note "finish its step and write .handoffs/<date>.md, blocks the end of that turn once until it is"
    note "written, and after /clear or a compaction tells the next session to read it. When a session ends it"
    note "lists the browser reads queued for an interactive session that it did not take. Other hooks are kept."
    if PROMPT_ID=hook-handoff confirm "Register the context handoff in ~/.claude/settings.json (backed up first)?"; then
      backup_settings
      if handoff_hook apply; then ok "registered"; else warn "could not write ~/.claude/settings.json"; fi
    else
      note "not registered. To do it later, re-run ./install.sh (or answer it in /desk-update)"
    fi
    ;;
esac

# Compaction mode for the handoff: with CLAUDE_AUTOCOMPACT_PCT_OVERRIDE in settings.json's env, Claude
# Code compacts a session on its own and the handoff carries over without /clear. AUTOCOMPACT_PCT is
# above §2's default 45, so the handoff is written before the compaction. A value already set is kept.
AUTOCOMPACT_PCT=55
# settings_env check|apply <name> <value>: exit 0 when <name> is already in settings.json's env, 1 when
# not (apply then sets it), 2 when settings.json is unreadable.
settings_env() {
  python3 - "$SETTINGS" "$@" <<'PY'
import json, os, sys
path, mode, name, value = sys.argv[1:5]
data = {}
if os.path.exists(path):
    try:
        with open(path) as f:
            raw = f.read()
        data = json.loads(raw) if raw.strip() else {}
    except Exception:
        sys.exit(2)
if not isinstance(data, dict) or not isinstance(data.get("env", {}), dict):
    sys.exit(2)
if name in data.get("env", {}):
    sys.exit(0)
if mode == "check":
    sys.exit(1)
data.setdefault("env", {})[name] = value
exec(os.environ["DESK_WRITE_JSON_PY"])
write_json(path, data)
PY
}
rc=0; settings_env check CLAUDE_AUTOCOMPACT_PCT_OVERRIDE "$AUTOCOMPACT_PCT" || rc=$?
case "$rc" in
  0) ok "compaction mode already set (CLAUDE_AUTOCOMPACT_PCT_OVERRIDE)" ;;
  2) warn "$SETTINGS is not valid JSON; fix it, then re-run to set compaction mode" ;;
  *)
    note "Sets CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=$AUTOCOMPACT_PCT in settings.json's env: Claude Code then"
    note "compacts a session at $AUTOCOMPACT_PCT% of its window and carries on, and the context handoff"
    note "carries over through the compaction instead of asking you to /clear, then /desk-resume."
    note "Keep §2 'Handoff at context %' below it. It applies to sessions started afterwards."
    if PROMPT_ID=compaction confirm "Set compaction mode in ~/.claude/settings.json (backed up first)?"; then
      backup_settings
      if settings_env apply CLAUDE_AUTOCOMPACT_PCT_OVERRIDE "$AUTOCOMPACT_PCT"; then ok "set"; else warn "could not write ~/.claude/settings.json"; fi
    else
      note "not set: the handoff keeps asking for /clear. To set it later, re-run ./install.sh"
    fi
    ;;
esac

# The gh call log's wrapper in your own Claude sessions: each Claude login profile's settings.json
# (~/.claude and every ~/.claude-logins/login-*) gets CLAUDE_ENV_FILE, the file Claude Code sources
# before each Bash command, set to desk's gh-shim/env.sh, and DESK_GH_SHIM, the folder that file puts
# first on PATH, so `gh` in a session runs desk's wrapper ahead of Homebrew's gh, as a worker's does
# (spawn-worker.sh). ~/.claude/desk/bin is a link through `current`, so the path outlives a release.
GH_SHIM_DIR="$DESKDIR/bin/gh-shim"
# gh_shim_env check|apply <settings.json> <shim folder>: exit 0 when its env already sets
# CLAUDE_ENV_FILE to <shim folder>/env.sh and DESK_GH_SHIM to <shim folder>; 3 when CLAUDE_ENV_FILE
# names another file, which is yours and kept (apply changes nothing); 1 when not (apply sets both);
# 2 when the file is unreadable.
gh_shim_env() {
  python3 - "$@" <<'PY'
import json, os, sys
mode, path, shim = sys.argv[1:4]
want = {"CLAUDE_ENV_FILE": os.path.join(shim, "env.sh"), "DESK_GH_SHIM": shim}
data = {}
if os.path.exists(path):
    try:
        with open(path) as f:
            raw = f.read()
        data = json.loads(raw) if raw.strip() else {}
    except Exception:
        sys.exit(2)
if not isinstance(data, dict) or not isinstance(data.get("env", {}), dict):
    sys.exit(2)
env = data.get("env", {})
if all(env.get(k) == v for k, v in want.items()):
    sys.exit(0)
if env.get("CLAUDE_ENV_FILE") not in (None, want["CLAUDE_ENV_FILE"]):
    sys.exit(3)
if mode == "check":
    sys.exit(1)
data.setdefault("env", {}).update(want)
exec(os.environ["DESK_WRITE_JSON_PY"])
write_json(path, data)
PY
}
# The login folders, one per line, less each whose name logins.mjs says is never a login's (login-N.lock).
GH_LOGINS="$(node --input-type=module -e '
import { pathToFileURL } from "node:url";
const { scratchEnding } = await import(pathToFileURL(process.argv[1]).href);
for (const dir of process.argv.slice(2)) if (!scratchEnding(dir)) console.log(dir);
' "$DESKDIR/bin/logins.mjs" "$HOME"/.claude-logins/login-* 2>/dev/null)" || {
  GH_LOGINS=""; warn "could not list the logins in ~/.claude-logins, so desk's gh wrapper was checked in ~/.claude alone"; }
GH_SHIM_TODO=""
while IFS= read -r gh_profile; do
  [ -d "$gh_profile" ] || continue
  gh_settings="$gh_profile/settings.json"
  rc=0; gh_shim_env check "$gh_settings" "$GH_SHIM_DIR" || rc=$?
  case "$rc" in
    0) ok "gh runs desk's wrapper in the sessions of $gh_profile" ;;
    2) warn "$gh_settings is not valid JSON; fix it, then re-run so gh runs desk's wrapper there" ;;
    3) warn "$gh_settings sets CLAUDE_ENV_FILE to a file of yours, kept: source $GH_SHIM_DIR/env.sh from it, with DESK_GH_SHIM=$GH_SHIM_DIR, so gh runs desk's wrapper there" ;;
    *) GH_SHIM_TODO="$GH_SHIM_TODO$gh_settings
" ;;
  esac
done <<EOF
$CLAUDE_DIR
$GH_LOGINS
EOF
if [ -n "$GH_SHIM_TODO" ]; then
  note "Sets CLAUDE_ENV_FILE=$GH_SHIM_DIR/env.sh and DESK_GH_SHIM=$GH_SHIM_DIR in the env of each"
  note "Claude login's settings.json below, so gh in your sessions goes through desk's wrapper, which"
  note "logs the call (desk-gh calls) and records which counter refused a rate-limited one. It applies"
  note "to sessions started afterwards."
  while IFS= read -r gh_settings; do [ -z "$gh_settings" ] || note "  $gh_settings"; done <<EOF
$GH_SHIM_TODO
EOF
  if PROMPT_ID=gh-shim-env confirm "Put desk's gh wrapper first on PATH in these Claude logins (each settings.json backed up first)?"; then
    while IFS= read -r gh_settings; do
      [ -n "$gh_settings" ] || continue
      if [ "$gh_settings" = "$SETTINGS" ]; then backup_settings
      elif [ -f "$gh_settings" ]; then cp -p "$gh_settings" "$gh_settings.bak-desk-$TS"; note "backup: $gh_settings.bak-desk-$TS"; fi
      if gh_shim_env apply "$gh_settings" "$GH_SHIM_DIR"; then ok "set in $gh_settings"; else warn "could not write $gh_settings"; fi
    done <<EOF
$GH_SHIM_TODO
EOF
  else
    note "not set: gh in your sessions runs Homebrew's gh, unlogged. To set it later, re-run ./install.sh"
  fi
fi

# Autopilot worker Stop hook: blocks a worker ending its turn with a background task running. Never
# registered in settings.json: worker-settings.mjs adds it to each worker's own settings.
WORKER_STOP_HOOK="$CLAUDE_DIR/hooks/desk-worker-stop.py"
install_file "$SRC/hooks/desk-worker-stop.py" "$WORKER_STOP_HOOK"
chmod +x "$WORKER_STOP_HOOK"
wrote "hook     ~/.claude/hooks/desk-worker-stop.py (autopilot workers only; nothing to register)"

# Autopilot worker Read hook: refuses a worker re-reading a file it holds unchanged. Registered the
# same way, in each worker's own settings.
WORKER_REREAD_HOOK="$CLAUDE_DIR/hooks/desk-worker-reread.py"
install_file "$SRC/hooks/desk-worker-reread.py" "$WORKER_REREAD_HOOK"
chmod +x "$WORKER_REREAD_HOOK"
wrote "hook     ~/.claude/hooks/desk-worker-reread.py (autopilot workers only; nothing to register)"

# Autopilot worker Bash hook: with the wrappers lever on, a refused command is refused naming the
# single command that does the same. Registered the same way, only with that lever on.
WORKER_HINTS_HOOK="$CLAUDE_DIR/hooks/desk-worker-hints.py"
install_file "$SRC/hooks/desk-worker-hints.py" "$WORKER_HINTS_HOOK"
chmod +x "$WORKER_HINTS_HOOK"
wrote "hook     ~/.claude/hooks/desk-worker-hints.py (autopilot workers only; nothing to register)"

# The deny-only plan (skills/desk-setup/references/baseline-deny.json): Slack send and write
# tools, gh pr merge --admin, and best-effort force, delete and mirror pushes. It only takes
# capability away, whatever /desk-setup is later answered.
HARNESS="$AGENTS/desk-setup/bin/harness-rules.py"
rc=0; python3 "$HARNESS" --settings "$SETTINGS" baseline --check >/dev/null 2>&1 || rc=$?
case "$rc" in
  0) ok "the always-on deny rules are already in ~/.claude/settings.json" ;;
  2) warn "$SETTINGS is not valid JSON; fix it, then re-run to add the always-on deny rules" ;;
  *)
    note "Adds deny rules at user level: the Slack connector's send and write tools (drafts stay"
    note "possible), gh pr merge --admin, and git push with --force, -f, +refspec, --delete, -d or"
    note "--mirror. The push patterns are best-effort: git also takes -qf, --forc, --delet. Other rules are kept."
    note "It also drops allow rules an earlier setup granted that no row grants any more (unpinned gh pr merge)."
    if PROMPT_ID=deny-rules confirm "Add the always-on deny rules to ~/.claude/settings.json (backed up first)?" 0 \
        "python3 \"$HARNESS\" --settings \"$SETTINGS\" baseline"; then
      if out="$(python3 "$HARNESS" --settings "$SETTINGS" baseline 2>&1)"; then
        ok "always-on deny rules applied, and any retired allow rules dropped (recorded in ~/.claude/desk/harness-rules.json)"
        printf '%s\n' "$out" | grep -E '^(RETIRED|retired) ' | sed 's/^/        /' || true
      else
        warn "could not add the deny rules"; show_err "$out"
      fi
    else
      note "not added. /desk-setup adds them before it offers any allow rule"
    fi
    ;;
esac

# Rules /desk-setup recorded in a repo's own settings.local.json that no row writes any more
# (unpinned gh pr merge allows, the desk-jira create assignee ask). Retiring them is not a question:
# the allows only take capability away, and the ask only guarded what desk-jira now refuses itself.
for ledger in "$CONFIG_ROOT"/repos/*/harness-rules.json; do
  [ -f "$ledger" ] || continue
  slug="$(basename "$(dirname "$ledger")")"
  root="$(DESK_CONFIG="$(dirname "$ledger")/config.md" node "$DESKDIR/bin/desk-env-cli.mjs" get repo-root 2>/dev/null || true)"
  if [ -z "$root" ] || [ ! -d "$root" ]; then
    warn "$slug: its §2 Primary repo root is not a directory, so its retired allow rules were not checked (run /desk-setup there)"
    continue
  fi
  rc=0; out="$(python3 "$HARNESS" --settings "$root/.claude/settings.local.json" --ledger "$ledger" retire 2>&1)" || rc=$?
  lines="$(printf '%s\n' "$out" | grep -E '^(RETIRED|retired|REPLACED|REOWNED|backup|synced|differs|FAILED) ' || true)"
  if [ "$rc" -ne 0 ]; then
    warn "$slug: could not finish retiring its retired rules"; show_err "$out"
  elif [ -n "$lines" ]; then
    ok "$slug: retired rules checked in $root/.claude/settings.local.json"
    printf '%s\n' "$lines" | sed 's/^/        /'
  fi
done

# ---------------------------------------------------------------------------------------------
section "Claude Code plugins"

plugin_json="$(claude plugin list --json 2>/dev/null || echo '[]')"
missing_plugins=""
for p in $PLUGINS; do
  if printf '%s' "$plugin_json" | jq -e --arg id "$p" '.[] | select(.id == $id and .enabled)' >/dev/null 2>&1; then
    ok "$p"
  elif printf '%s' "$plugin_json" | jq -e --arg id "$p" '.[] | select(.id == $id)' >/dev/null 2>&1; then
    warn "$p is installed but disabled. Run: claude plugin enable $p"
  else
    missing_plugins="$missing_plugins $p"
  fi
done

if [ -n "$missing_plugins" ]; then
  note "missing:$missing_plugins"
  plugin_cmds="claude plugin marketplace add anthropics/claude-plugins-official"
  case "$missing_plugins" in *@openai-codex*) plugin_cmds="$plugin_cmds; claude plugin marketplace add openai/codex-plugin-cc" ;; esac
  for p in $missing_plugins; do plugin_cmds="$plugin_cmds; claude plugin install $p --scope user"; done
  if PROMPT_ID=plugins confirm "Install the missing plugins now, user scope?" 0 "$plugin_cmds"; then
    if ! out="$(claude plugin marketplace add anthropics/claude-plugins-official 2>&1)"; then
      warn "could not add the claude-plugins-official marketplace (fine if it is already added)"; show_err "$out"
    fi
    case "$missing_plugins" in
      *@openai-codex*)
        if ! out="$(claude plugin marketplace add openai/codex-plugin-cc 2>&1)"; then
          warn "could not add the openai-codex marketplace (fine if it is already added)"; show_err "$out"
        fi ;;
    esac
    for p in $missing_plugins; do
      if out="$(claude plugin install "$p" --scope user 2>&1)"; then ok "installed $p"
      else warn "failed: claude plugin install $p --scope user"; show_err "$out"; fi
    done
  else
    note "to install by hand:"
    note "  claude plugin marketplace add anthropics/claude-plugins-official"
    note "  claude plugin marketplace add openai/codex-plugin-cc"
    for p in $missing_plugins; do note "  claude plugin install $p --scope user"; done
  fi
fi

# ---------------------------------------------------------------------------------------------
section "Playwright MCP  (Claude's browser, signed in from the one saved GitHub login)"

# Claude's browser is desk's pinned @playwright/mcp (installed above), registered at user level in
# ~/.claude.json, so a plugin update cannot undo it, and run with --isolated --storage-state <the saved
# login>: every session in every repo and worktree starts from the GitHub login github-signin.mjs saved,
# and none holds a profile lock. node goes in by absolute path because Claude Code starts the server
# from whatever directory the session opened in, where a version manager may not put node on PATH;
# re-run this after removing that node. No npx, so a monorepo's npm overrides cannot break the start.
# The playwright plugin would start its own server beside it, signed out, so it is disabled.
LOGIN_FILE="$PROFILE_DIR.github-session.json"
if [ ! -f "$PW_MCP_CLI" ]; then
  warn "desk's @playwright/mcp is not installed (above), so Claude's browser is not registered; re-run ./install.sh"
else
  if [ ! -f "$LOGIN_FILE" ]; then
    # An empty storage state, so the server starts before the first sign-in; github-signin.mjs replaces it.
    mkdir -p "$(dirname "$LOGIN_FILE")"
    (umask 077 && printf '{"cookies": [], "origins": []}\n' > "$LOGIN_FILE")
  fi
  want_mcp="$(jq -cn --arg node "$(command -v node)" --arg cli "$PW_MCP_CLI" --arg login "$LOGIN_FILE" \
    --arg browsers "$PW_HOME/browsers" \
    '{type: "stdio", command: $node, args: [$cli, "--browser", "chromium", "--isolated", "--storage-state", $login],
      env: {PLAYWRIGHT_BROWSERS_PATH: $browsers}}')"
  have_mcp="$(jq -c '.mcpServers.playwright // empty' "$HOME/.claude.json" 2>/dev/null || true)"
  if [ -n "$have_mcp" ] && [ "$(printf '%s' "$have_mcp" | jq -S .)" = "$(printf '%s' "$want_mcp" | jq -S .)" ]; then
    ok "user-level playwright server: desk's @playwright/mcp $PLAYWRIGHT_MCP_VERSION on ${LOGIN_FILE#"$HOME"/}"
  else
    mcp_cmd="claude mcp add-json --scope user playwright '$want_mcp'"
    if [ -n "$have_mcp" ]; then
      note "replaces your user-level playwright server: $have_mcp"
      mcp_cmd="claude mcp remove --scope user playwright; $mcp_cmd"
    fi
    if PROMPT_ID=playwright-mcp confirm "Register desk's Playwright MCP as your user-level playwright server?" 0 "$mcp_cmd"; then
      [ -z "$have_mcp" ] || claude mcp remove --scope user playwright >/dev/null 2>&1 || true
      if out="$(claude mcp add-json --scope user playwright "$want_mcp" 2>&1)"; then
        ok "registered the user-level playwright server; takes effect when Claude Code restarts"
        wrote "mcp      playwright in ~/.claude.json (user level, desk's @playwright/mcp)"
      else
        warn "could not register the playwright MCP server"; show_err "$out"
      fi
    fi
  fi
fi
if printf '%s' "$plugin_json" | jq -e '.[] | select(.id == "playwright@claude-plugins-official" and .enabled)' >/dev/null 2>&1; then
  note "the playwright plugin starts its own browser server beside desk's, on a profile that is not signed in"
  if PROMPT_ID=playwright-plugin-off confirm "Disable the playwright plugin (desk's user-level server replaces it)?" 0 \
      "claude plugin disable playwright@claude-plugins-official"; then
    if out="$(claude plugin disable playwright@claude-plugins-official 2>&1)"; then ok "disabled playwright@claude-plugins-official"
    else warn "could not disable the playwright plugin"; show_err "$out"; fi
  fi
fi
note "sign in to GitHub once per machine, and again when GitHub expires it: node ~/.claude/desk/bin/github-signin.mjs"

# ---------------------------------------------------------------------------------------------
section "Skill index  -> ~/.agents/skills/skill-index"

# After the plugins, so their skills are indexed too. The index is desk-owned and rebuilt every run;
# listing skills by name only changes settings.json, so that part is asked.
if out="$(python3 "$SRC/bin/skills-upstream" index 2>&1)"; then
  printf '%s\n' "$out" | while IFS= read -r l; do case "$l" in *"no area for"*) warn "${l#skill-index: }" ;; *) ok "${l#skill-index: }" ;; esac; done
  wrote "skill    ~/.agents/skills/skill-index (areas map + one description file per area)"
  rc=0; python3 "$SRC/bin/skills-upstream" index --quiet --name-only --check >/dev/null 2>&1 || rc=$?
  case "$rc" in
    0) ok "skills are listed to Claude by name only, full descriptions in skill-index" ;;
    2) warn "$SETTINGS is not valid JSON; fix it, then re-run to list skills by name only" ;;
    *)
      note "Claude Code resends every skill's description on every turn (~30,000 characters here, measured"
      note "2026-09-30) and cuts descriptions to fit. This lists your own and claude.ai skills by name only,"
      note "shrinks the listing budget to 0.3% of the context window (plugin skills cannot be set name-only),"
      note "and adds ~/.claude/rules/desk-skill-index.md pointing Claude at skill-index, whose area files hold"
      note "every full description. Entries you already set in skillOverrides are kept."
      if PROMPT_ID=skill-listing confirm "List skills by name only in ~/.claude/settings.json (backed up first)?" 0 \
          "cp -p \"$SETTINGS\" \"$SETTINGS.bak-desk-$TS\"; python3 \"$SRC/bin/skills-upstream\" index --quiet --name-only"; then
        backup_settings
        if out="$(python3 "$SRC/bin/skills-upstream" index --quiet --name-only 2>&1)"; then ok "${out#skill-index: }"
        else warn "could not update ~/.claude/settings.json"; show_err "$out"; fi
      else
        note "not changed. To do it later, re-run ./install.sh"
      fi
      ;;
  esac
else
  warn "could not build the skill index"; show_err "$out"
fi

# ---------------------------------------------------------------------------------------------
section "Status line  -> ~/.claude/statusline-command.sh (claude-statusline)"

# The status line stays its own repo; vendor/sources.json pins a commit (`tools`), and this runs the
# repo's own installer at that commit. /desk-update moves the pin. A status line desk did not install
# (`statusline other`) is the user's, so replacing it is its own question, never taken by --yes.
rc=0; out="$(python3 "$SRC/bin/skills-upstream" statusline check 2>&1)" || rc=$?
orc=0; other="$(python3 "$SRC/bin/skills-upstream" statusline other 2>/dev/null)" || orc=$?
if [ "$orc" = 2 ]; then
  warn "$SETTINGS is not valid JSON; fix it, then re-run to check the status line"
elif [ "$rc" = 0 ] && [ "$orc" = 1 ]; then
  ok "claude-statusline $out"
elif [ "$rc" != 0 ] && [ "$rc" != 1 ]; then
  warn "could not check the status line"; show_err "$out"
else
  sl_apply="cp -p \"$SETTINGS\" \"$SETTINGS.bak-desk-$TS\"; python3 \"$SRC/bin/skills-upstream\" statusline install"
  if [ "$orc" = 0 ]; then
    warn "your status line is not one desk installed: $other"
    note "claude-statusline ($out) would replace it; it is not changed unless you say so."
    sl_q="Replace your statusLine command with claude-statusline (settings.json backed up first)?"; sl_big=1
  else
    note "claude-statusline: $out"
    note "Runs its own installer at the pinned commit: it writes ~/.claude/statusline-command.sh and"
    note "merges a statusLine entry into ~/.claude/settings.json. Other settings are kept."
    sl_q="Install claude-statusline (settings.json backed up first)?"; sl_big=0
  fi
  if PROMPT_ID=statusline confirm "$sl_q" "$sl_big" "$sl_apply"; then
    backup_settings
    if out="$(python3 "$SRC/bin/skills-upstream" statusline install 2>&1)"; then
      ok "$out"; note "takes effect in the next Claude Code session"
    else
      warn "could not install claude-statusline"; show_err "$out"
    fi
  else
    note "not installed. To do it later, re-run ./install.sh (or answer it in /desk-update)"
  fi
fi

# ---------------------------------------------------------------------------------------------
section "Repo configs  -> ~/.config/desk/repos/<owner__name>/"

mkdir -p "$CONFIG_ROOT/repos" && chmod 700 "$CONFIG_ROOT" "$CONFIG_ROOT/repos"
configured=0
SHADOWED=""
for c in "$CONFIG_ROOT"/repos/*/config.md; do
  [ -f "$c" ] || continue
  configured=$((configured + 1))
  slug="$(basename "$(dirname "$c")")"
  # The rows that still need an answer, as desk-env reads them (desk-env unset): no value of their own,
  # none from the machine profile and no schema default. A TODO in a note is not one.
  todos="$(DESK_CONFIG="$c" node "$DESKDIR/bin/desk-env-cli.mjs" unset 2>/dev/null | grep -c . || true)"
  if [ "${todos:-0}" -gt 0 ]; then warn "$slug: $todos unanswered fields (run /desk-setup in that repo)"
  else ok "$slug"; fi
  # A user-level skill (a vendored one this install links, say) with the name of a skill the repo
  # ships itself can load in place of the repo's copy. Read-only; each pair goes in the summary.
  root="$(DESK_CONFIG="$c" node "$SRC/desk/bin/desk-env-cli.mjs" get repo-root 2>/dev/null || true)"
  [ -n "$root" ] && [ -d "$root" ] || continue
  pairs="$(bash "$SRC/skills/desk-setup/bin/user-skill-copies.sh" "$root" 2>/dev/null | grep '^  WARN  user-level ' | sed 's/^  WARN  user-level //' || true)"
  [ -n "$pairs" ] || continue
  n="$(printf '%s\n' "$pairs" | wc -l | tr -d ' ')"
  warn "$slug: $n user-level skill path(s) shadow a skill this repo ships, so either copy can load (listed at the end)"
  SHADOWED="$SHADOWED$(printf '%s\n' "$pairs" | sed "s|^|  $slug: |")
"
done
[ "$configured" = 0 ] && note "no repo is configured yet: run /desk-setup inside each repo you want desk in"
note "template /desk-setup writes from: ~/.agents/skills/desk-setup/references/desk-config.template.md"
[ "$OS" = wsl ] && note "WSL: /desk-setup will ask for a Windows-visible handoff directory and a memory ceiling"

# ---------------------------------------------------------------------------------------------
section "Pinned third-party skills and the status line: upstream check"

# Upstreams change rarely, so this runs at most every 30 days; `/desk-update` or
# `skills-upstream outdated` checks on demand. It only reports; nothing is upgraded here.
if [ -f "$SRC/vendor/sources.json" ]; then
  age="$(python3 "$SRC/bin/skills-upstream" stamp-age-days 2>/dev/null || echo 9999)"
  if [ "$CHECK_ONLY" = 1 ]; then
    note "last checked ${age} day(s) ago; not checking under --check"
  elif [ "${age:-9999}" -ge 30 ]; then
    rc=0; out="$(python3 "$SRC/bin/skills-upstream" outdated 2>&1)" || rc=$?
    printf '%s\n' "$out" | sed 's/^/        /'
    case "$rc" in
      0)  ok "every pinned skill and tool matches its upstream" ;;
      10) warn "upstream has newer versions (above). Review and adopt them with /desk-update" ;;
      *)  warn "could not reach every source (above); try /desk-update later" ;;
    esac
  else
    ok "checked ${age} day(s) ago; next check after 30 days (or run /desk-update)"
  fi
fi

# ---------------------------------------------------------------------------------------------
section "desk-ui server  -> 127.0.0.1:4823 (launchd com.desk-skills.ui)"

# Writes ~/.config/desk/ui-token if missing and (re)loads the job on the release just installed. It
# never moves to another port: when another process holds 4823 the job is loaded but the server
# does not start until the port frees, and the rest of the install carries on.
install_desk_ui() {
  local out
  if [ "$OS" != mac ]; then
    note "skipped: the desk app's server runs under macOS launchd only"
  elif out="$(DESK_HOME="$DESKDIR" node "$DESKDIR/bin/desk-ui.mjs" install 2>&1)"; then
    ok "$out"
    wrote "desk-ui  ~/Library/LaunchAgents/com.desk-skills.ui.plist, ~/.config/desk/ui-token (./install.sh --uninstall-ui removes the job)"
  else
    warn "the desk-ui server was not started"; show_err "$out"
  fi
}
install_desk_ui

# ---------------------------------------------------------------------------------------------
section "Desk's terminals  -> pty daemon (launchd com.desk-skills.ptyd, node-pty in ~/.claude/desk/ptyd)"

# node-pty is installed with npm ci from desk/ptyd's committed lockfile, and only when that changed or
# the installed copy cannot start a program and cannot be repaired. One that does not build leaves
# terminals unavailable (the app says so) and is a warning, never a failed install. A daemon already
# running keeps running, and with it every open terminal.
install_desk_ptyd() {
  local out
  if [ "$OS" != mac ]; then
    note "skipped: Desk's terminals run under macOS launchd only"
  elif ! has npm; then
    warn "Desk's terminals are unavailable: npm is not on PATH to install node-pty"
  elif out="$(DESK_HOME="$DESKDIR" node "$DESKDIR/bin/desk-ptyd.mjs" install --src "$SRC/desk/ptyd" 2>&1)"; then
    ok "$out"
    case "$out" in *"already running"*) ;; *) wrote "desk-ptyd ~/Library/LaunchAgents/com.desk-skills.ptyd.plist, ~/.claude/desk/ptyd (./install.sh --uninstall removes them)" ;; esac
  else
    warn "Desk's terminals are unavailable; the rest of Desk works"; show_err "$out"
  fi
}
install_desk_ptyd

# ---------------------------------------------------------------------------------------------
section "Desk app  -> ~/.claude/desk/ui/dist (built from desk/ui, served by desk-ui)"

# Rebuilt only when desk/ui changed since the last build; an open window shows the new build once it
# reloads. A failed build keeps the previous one in service and is a warning, never a failed install.
install_desk_ui_app() {
  local out
  if [ "$OS" != mac ]; then
    note "skipped: the desk app's server runs under macOS launchd only"
  elif ! has npm; then
    warn "the desk app was not built: npm is not on PATH"
  elif out="$(DESK_HOME="$DESKDIR" node "$DESKDIR/bin/desk-app.mjs" install-ui --src "$SRC/desk/ui" 2>&1)"; then
    ok "$out"
    case "$out" in *unchanged*) ;; *) wrote "desk app ~/.claude/desk/ui/dist (./install.sh --uninstall-ui removes it)" ;; esac
  else
    warn "the desk app was not rebuilt"; show_err "$out"
  fi
}
install_desk_ui_app

# ---------------------------------------------------------------------------------------------
section "Desk.app  -> ~/Applications/Desk.app (built from desk/shell)"

# Rebuilt only when desk/shell changed since the last build. A failed build keeps the previous
# Desk.app and is a warning, never a failed install. The first build opens Desk.app, which signs
# itself in to the server; nothing prints the token.
install_desk_app() {
  local out
  if [ "$OS" != mac ]; then
    note "skipped: Desk.app is built on macOS only"
  elif ! has npm; then
    warn "Desk.app was not built: npm is not on PATH"
  elif out="$(DESK_HOME="$DESKDIR" node "$DESKDIR/bin/desk-app.mjs" install --src "$SRC/desk/shell" 2>&1)"; then
    ok "$out"
    case "$out" in *unchanged*) ;; *) wrote "Desk.app ~/Applications/Desk.app (./install.sh --uninstall-ui removes it)" ;; esac
  else
    warn "Desk.app was not rebuilt"; show_err "$out"
  fi
}
install_desk_app
section "Config drift  -> each repo's needs-you list"

# A release can add config rows the repos' configs lack. Those that need the person go on needs-you as one
# ask naming each row's repos, so a release installed mid-batch is not found out by a ticket parking on one.
if [ -f "$DESKDIR/bin/drift-asks.mjs" ]; then
  if out="$(DESK_HOME="$DESKDIR" node "$DESKDIR/bin/drift-asks.mjs" "$(DESK_HOME="$DESKDIR" node "$DESKDIR/bin/installed.mjs" version 2>/dev/null)" 2>&1)"; then
    printf '%s\n' "$out" | sed 's/^/  /'
  else
    warn "could not check the repos' configs for rows this release added"; show_err "$out"
  fi
fi

# ---------------------------------------------------------------------------------------------
section "Running autopilot  -> onto the code just installed"

# Last, once every file is in place: a merge driver or supervisor agent already running keeps the
# release it started with until it is started again. The version was recorded as the release went live.
# A supervisor agent that could not be reloaded is a warning: its line says whether it is now off.
restart_running() {
  local out l
  if out="$(DESK_HOME="$DESKDIR" node "$DESKDIR/bin/installed.mjs" restart 2>&1)"; then
    RUNNING="$out"
    while IFS= read -r l; do
      case "$l" in *": could not be reloaded: "*) warn "$l" ;; *) printf '  %s\n' "$l" ;; esac
    done <<< "$out"
  else
    warn "could not restart what is running"; show_err "$out"
  fi
}
if [ -f "$DESKDIR/bin/installed.mjs" ]; then
  restart_running
else
  note "this checkout ships no desk/bin/installed.mjs; nothing restarted"
fi

# An --accept or --decline id no prompt has: said, as a warning, so a typo does not pass for an answer.
for id in $(printf '%s' "$ACCEPT,$DECLINE" | tr ',' ' '); do
  case " $PROMPT_IDS " in *" $id "*) continue ;; esac
  case "$id" in skill-?*) continue ;; esac
  warn "--accept/--decline: no prompt has the id \"$id\" (ids: $PROMPT_IDS skill-<name>)"
done
printf '\nDone. %s warning(s) above.\n' "$WARNINGS"
if [ "$SKIPPED_N" -gt 0 ]; then
  echo "Skipped (no terminal): $SKIPPED_N prompt(s), nothing was changed for them. Each one and how to apply it:"
  printf '%s' "$SKIPPED"
fi
if [ -n "$WROTE" ]; then
  echo "Written or moved, because these paths are desk-owned (an edited copy is backed up"
  echo "under $BACKUP first):"
  printf '%s' "$WROTE"
fi
if [ -n "$SHADOWED" ]; then
  echo "Shadowed: a user-level skill with the name of one a configured repo ships, so either can load."
  echo "The repo's copy is the one its CI and teammates use; remove a user-level one by hand to run it:"
  printf '%s' "$SHADOWED"
fi
if [ -n "$RUNNING" ]; then
  echo "Running autopilot (merge drivers and supervisor agents):"
  printf '%s\n' "$RUNNING" | sed 's/^/        /'
fi
echo
echo "Next:"
echo "  1. Restart Claude Code so it loads the skills, plugins and the hooks you accepted."
echo "  2. cd into a repo and run /desk-setup. It detects that repo's Jira, checks, toolchain and"
echo "     conventions, has you confirm them, then asks every permission for that repo, one by one."
echo "     Nothing is granted until you answer it. Repeat per repo (it can start from another repo's answers)."
echo "  3. Then, in that repo: /desk-ticket ABC-123, or /desk-autopilot ABC-1 ABC-2 for a batch."
