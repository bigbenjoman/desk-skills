#!/usr/bin/env bash
# suite: auto-release (a pass installs desk-skills main once it passed its tests check and the macOS lane)
# layer: L2
# maintenance.mjs step on a fixed clock (DESK_MAINT_NOW), against a fake desk-skills checkout cloned
# from a scratch origin, a stubbed check-status command, an install.sh that records each run and
# writes installed.json, and fake queues for this repo and another. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"; B="$SRC/desk/bin"
T="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/test-release.XXXXXX")" && pwd -P)"
trap 'kill "$(cat "$T/holder" 2>/dev/null)" 2>/dev/null; rm -rf "$T"' EXIT
mkdir -p "$T/home" "$T/desk" "$T/state"
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; : > "$GIT_CONFIG_GLOBAL"
git config --global user.email t@example.com; git config --global user.name t
unset DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_REPO_ROOT DESK_WORKTREES_DIR DESK_DEFAULT_BRANCH \
  DESK_MAINT_NOW DESK_BOOT_TIME DESK_SOURCE_CHECKOUT DESK_RELEASE_CHECK_CMD DESK_RELEASE_MACOS_CMD DESK_RELEASE_RERUN_CMD DESK_RELEASE_MACOS_SHARD
PASS=0; FAIL=0; out=""
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }

git init -q -b main "$T/repo"; git -C "$T/repo" commit -q --allow-empty -m init
cat > "$T/config.md" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$T/repo\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Maintenance window | \`none\` | \`none\` |
EOF

# desk-skills: a scratch origin and the checkout cloned from it on main. Its install.sh records each
# run with its arguments and how much it read on stdin, and writes installed.json as the real one does.
# It prints $T/install.out where there is one, as the real one prints what installed.mjs restart said.
git init -q -b main "$T/seed"
printf '#!/bin/sh\necho "release=${DESK_RELEASE_INSTALL:-}" >> "%s/install.env"\necho "installed args=$* stdin=$(wc -c | tr -d " ")" >> "%s/install.calls"\nprintf %s "$(git rev-parse HEAD)" > "%s/desk/installed.json"\n[ -f "%s/install.out" ] && cat "%s/install.out"\ntrue\n' \
  "$T" "$T" "'{\"commit\": \"%s\"}\n'" "$T" "$T" "$T" > "$T/seed/install.sh"
chmod +x "$T/seed/install.sh"
git -C "$T/seed" add install.sh; git -C "$T/seed" commit -q -m one
git init -q --bare -b main "$T/origin.git"; git -C "$T/seed" push -q "$T/origin.git" main
git clone -q -b main "$T/origin.git" "$T/desk-src"
(cd "$T/desk-src" && ./install.sh </dev/null); : > "$T/install.calls"
# upstream <message> [<file>]: lands a commit on origin, adding <file> when given.
upstream(){ if [ -n "${2:-}" ]; then echo x > "$T/seed/$2"; git -C "$T/seed" add "$2"; fi
  git -C "$T/seed" commit -q --allow-empty -m "$1"; git -C "$T/seed" push -q "$T/origin.git" main; }
originhead(){ git -C "$T/seed" rev-parse HEAD; }
srchead(){ git -C "$T/desk-src" rev-parse HEAD; }

# stub <name> <state>: $T/<name>.sh prints $T/<name>.<commit> where there is one, else
# $T/<name>.state, and records the commit asked about. One for the tests check, one for the macOS
# lane (every commit passes it until the macOS cases below say otherwise).
stub(){ printf '#!/bin/sh\necho "$1" >> "%s/%s.calls"\nif [ -f "%s/%s.$1" ]; then cat "%s/%s.$1"; else cat "%s/%s.state"; fi\n' \
  "$T" "$1" "$T" "$1" "$T" "$1" "$T" "$1" > "$T/$1.sh"; echo "$2" > "$T/$1.state"; }
stub check pending
stub macos success
# The re-run of a cancelled tests run (rerunTests): none to re-run, until the DS-1494 cases say otherwise.
stub rerun none

# The session registry (claude agents --json) and PR states (gh pr view <n> ... --json state,...) the
# Stage 7 wait reads: $T/agents.json, unreadable while $T/registry.down exists, and $T/pr.<n>, else
# OPEN. A Stage 7 row runs in session s-live, whose pid is this shell's, unless a case says otherwise.
mkdir -p "$T/bin" "$HOME/.claude"
printf '#!/bin/sh\n[ "$1 $2" = "agents --json" ] || exit 1\n[ -f "%s/registry.down" ] && exit 1\ncat "%s/agents.json"\n' "$T" "$T" > "$T/bin/claude"
# gh api's check-runs read (releaseCheck without DESK_RELEASE_CHECK_CMD) answers with $T/runs.<commit>,
# else no check runs at all, through the real jq expression, and records the commit in check.calls.
cat > "$T/bin/gh" <<EOF
#!/bin/sh
if [ "\$1" = api ]; then
  sha=\$(printf '%s\n' "\$2" | sed -n 's|.*/commits/\([0-9a-f]*\)/check-runs.*|\1|p')
  echo "\$sha" >> "$T/check.calls"
  [ "\$3" = --jq ] || exit 1
  if [ -f "$T/runs.\$sha" ]; then jq -r "\$4" "$T/runs.\$sha"; else echo '{"check_runs":[]}' | jq -r "\$4"; fi
  exit
fi
# The macOS lane's read (macosCheck without DESK_RELEASE_MACOS_CMD): its successful runs from
# $T/macos-runs.json, its finished runs from $T/macos-done.json (none without it), and each run's jobs
# from $T/jobs.<id> through the real jq expression. With GH_DEBUG set (desk's gh wrapper sets it for a
# run view), a run view echoes the git commands gh runs on stderr, as gh does, and records its run in
# ghdebug.calls; $T/stdout.noise, where there is one, is printed on stdout after its answer.
if [ "\$1 \$2 \$8" = "run list completed" ]; then echo "run list completed" >> "$T/ghrun.calls"; cat "$T/macos-done.json" 2>/dev/null || echo '[]'; exit; fi
# The lane's runs on every branch, in any state (laneRuns), come from $T/macos-live.json, none without it, and
# a re-run records its arguments in shardrerun.calls, and fails while $T/shardrerun.down exists.
if [ "\$1 \$2 \$5" = "run list --limit" ]; then cat "$T/macos-live.json" 2>/dev/null || echo '[]'; exit; fi
if [ "\$1 \$2" = "run rerun" ]; then [ -f "$T/shardrerun.down" ] && exit 1; echo "\$*" >> "$T/shardrerun.calls"; exit 0; fi
if [ "\$1 \$2" = "run list" ]; then echo "run list" >> "$T/ghrun.calls"; cat "$T/macos-runs.json"; exit; fi
if [ "\$1 \$2" = "run view" ]; then
  echo "run view \$3" >> "$T/ghrun.calls"
  if [ -n "\${GH_DEBUG:-}" ]; then echo "\$3" >> "$T/ghdebug.calls"; printf '%s\n' '[git remote -v]' '[git config --get-regexp ^remote\..*\.gh-resolved\$]' >&2; fi
  jq -r "\$7" "$T/jobs.\$3"; [ -f "$T/stdout.noise" ] && cat "$T/stdout.noise"; exit 0
fi
# A dispatch of the lane records its arguments in dispatch.calls, and fails while $T/dispatch.down exists.
if [ "\$1 \$2" = "workflow run" ]; then [ -f "$T/dispatch.down" ] && exit 1; echo "\$*" >> "$T/dispatch.calls"; exit 0; fi
[ "\$1 \$2" = "pr view" ] || exit 1
s=\$(cat "$T/pr.\$3" 2>/dev/null || echo OPEN)
printf '{"state":"%s"}\n' "\$s"
EOF
chmod +x "$T/bin/claude" "$T/bin/gh"; export PATH="$T/bin:$PATH"
printf '[{"sessionId":"s-live","pid":%s}]\n' "$$" > "$T/agents.json"

export DESK_CONFIG="$T/config.md" DESK_HOME="$T/desk" DESK_AUTOPILOT_STATE="$T/state" DESK_QUEUE="$T/queue.json" \
  DESK_SOURCE_CHECKOUT="$T/desk-src" DESK_RELEASE_CHECK_CMD="sh $T/check.sh" DESK_RELEASE_MACOS_CMD="sh $T/macos.sh" DESK_RELEASE_RERUN_CMD="sh $T/rerun.sh" DESK_MAINT_DIR="$T/maint"
printf '{"version":1,"batch":"r","tickets":{}}\n' > "$T/queue.json"
cd "$T/repo" || exit 1
calls(){ if [ -f "$T/$1.calls" ]; then wc -l < "$T/$1.calls" | tr -d ' '; else echo 0; fi; }
mlog(){ cat "$T/maint/maintenance.log" 2>/dev/null; }
fetched(){ node -e 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).fetched_at ?? "") } catch { console.log("") }' "$T/maint/release.json"; }
installed(){ node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).commit)' "$T/desk/installed.json"; }
pushes(){ node -e 'console.log(JSON.parse(process.argv[1]).push.length)' "$out"; }
# waiting <field>: release.json's wait on Stage 7 sessions (passes: the most any one repo counted).
waiting(){ node -e 'try { const w = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).waiting; console.log(w == null ? "" : process.argv[2] === "passes" ? Math.max(...Object.values(w.passes)) : w[process.argv[2]]) } catch { console.log("") }' "$T/maint/release.json" "$1"; }
# mwait: release.json's wait on macOS, as "<installed> <run> <shard>: <why>" ("<installed> none" with no fault).
mwait(){ node -e 'try { const w = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).macos_wait; console.log(w ? `${w.base} ${w.fault ? `${w.fault.run} ${w.fault.shards.map((x) => `${x.name}: ${x.why}`).join(", ")}` : "none"}` : "") } catch { console.log("") }' "$T/maint/release.json"; }
# unwait: forgets the wait, so a case that holds the install starts its count afresh.
unwait(){ node -e 'const f = process.argv[1], fs = require("fs"); const s = JSON.parse(fs.readFileSync(f, "utf8")); delete s.waiting; fs.writeFileSync(f, JSON.stringify(s))' "$T/maint/release.json"; }
# refetch: forgets when origin was last fetched, so the next step fetches whatever its time.
refetch(){ node -e 'const f = process.argv[1], fs = require("fs"); const s = JSON.parse(fs.readFileSync(f, "utf8")); delete s.fetched_at; fs.writeFileSync(f, JSON.stringify(s))' "$T/maint/release.json"; }
# One step at the given time: $out is its JSON.
step(){ out=$(DESK_MAINT_NOW="$1" node "$B/maintenance.mjs" step 2>&1); }

# ---- AC7: main equal to the installed commit ---------------------------------------------------
step 2026-10-27T09:00:00Z
check "AC7 origin is fetched, nothing else"                 '[ "$(fetched)" = 2026-10-27T09:00:00.000Z ] && [ "$(calls check)" = 0 ] && [ "$(calls install)" = 0 ] && ! grep -q "release:" <<< "$out"'
step 2026-10-27T09:02:00Z
check "AC7 not fetched again within 5 minutes"              '[ "$(fetched)" = 2026-10-27T09:00:00.000Z ] && [ "$(calls check)" = 0 ]'
old=$(srchead); upstream two; new=$(originhead)
step 2026-10-27T09:04:00Z
check "AC7 a commit landed since is not seen until the next fetch" '[ "$(calls check)" = 0 ] && ! grep -q "release:" <<< "$out"'

# ---- AC2: the check pending --------------------------------------------------------------------
step 2026-10-27T09:06:00Z
check "AC2 fetched after 5 minutes and the check is read on origin/main's head" '[ "$(fetched)" = 2026-10-27T09:06:00.000Z ] && grep -qx "$new" "$T/check.calls"'
check "AC2 nothing is pulled or installed"                  '[ "$(srchead)" = "$old" ] && [ "$(calls install)" = 0 ]'
check "AC2 the report says it waits for the check"          'grep -q "release: desk-skills main ${new:0:12} is ahead of the installed ${old:0:12}; waiting for main'"'"'s tests check on it" <<< "$out"'

# ---- AC3: the check failed ---------------------------------------------------------------------
echo failure > "$T/check.state"
step 2026-10-27T09:07:00Z
check "AC3 nothing is pulled or installed"                  '[ "$(srchead)" = "$old" ] && [ "$(calls install)" = 0 ]'
check "AC3 one push names the commit"                       '[ "$(pushes)" = 1 ] && grep -q "release-failed-$new" <<< "$out" && grep -q "check failed (failure) on ${new:0:12}" <<< "$out"'
step 2026-10-27T09:08:00Z
check "AC3 a later pass returns the same push, so a failed send is tried again, and logs nothing new" '[ "$(pushes)" = 1 ] && grep -q "release-failed-$new" <<< "$out" && [ "$(mlog | grep -c "check failed")" = 1 ]'
git init -q -b main "$T/repo2"; git -C "$T/repo2" commit -q --allow-empty -m init
out=$(cd "$T/repo2" && DESK_MAINT_NOW=2026-10-27T09:08:30Z node "$B/maintenance.mjs" step 2>&1)
check "AC3 another repo's pass does not push it"            '[ "$(pushes)" = 0 ] && grep -q "check failed (failure) on ${new:0:12}" <<< "$out"'
sleep 300 & echo $! > "$T/holder"
mkdir -p "$T/maint/release.lock.d"; cat "$T/holder" > "$T/maint/release.lock.d/pid"
step 2026-10-27T09:09:00Z
check "AC3 a pass that cannot take the release lock still returns the push, so its key is kept" '[ "$(pushes)" = 1 ] && grep -q "release-failed-$new" <<< "$out" && grep -q "release: skipped" <<< "$out"'
kill "$(cat "$T/holder")"; rm -r "$T/maint/release.lock.d"

# ---- AC4: a worker at Stage 7 ------------------------------------------------------------------
upstream three; new=$(originhead); echo success > "$T/check.state"
mkdir -p "$T/desk/repos/other"
printf '{"version":1,"batch":"o","tickets":{"O-1":{"key":"O-1","state":"running","stage":"7/9","session_id":"s-live"},"O-2":{"key":"O-2","state":"running","stage":"4/9"}}}\n' > "$T/desk/repos/other/queue.json"
step 2026-10-27T09:15:00Z
check "AC4 the install waits"                               '[ "$(srchead)" = "$old" ] && [ "$(calls install)" = 0 ]'
check "AC3 once origin/main moves past the failed commit its push stops" '[ "$(pushes)" = 0 ]'
check "AC4 the report names the worker, and only it"        'grep -q "waiting to install it for other O-1 at Stage 7 (waited" <<< "$out"'
rm -r "$T/desk/repos"
printf '{"version":1,"batch":"r","tickets":{"R-1":{"key":"R-1","state":"running","stage":null,"handoff_stage":7,"session_id":"s-live"}}}\n' > "$T/queue.json"
step 2026-10-27T09:16:00Z
check "AC4 a worker started at Stage 7 in this repo's queue holds it too" '[ "$(calls install)" = 0 ] && grep -q "R-1 at Stage 7" <<< "$out"'
# #773: a ticket handed off to Stage 7 is triaged with its handoff pending until its session starts,
# keeping the stage its last session reached.
unwait
printf '{"version":1,"batch":"r","tickets":{"R-2":{"key":"R-2","state":"triaged","stage":"6/9","handoff":"pending","handoff_stage":"7"},"R-3":{"key":"R-3","state":"triaged","stage":"3/9","handoff":"pending","handoff_stage":"4b"}}}\n' > "$T/queue.json"
step 2026-10-27T09:16:20Z
check "#773 a ticket waiting on its Stage 7 session holds the install, named as waiting" '[ "$(calls install)" = 0 ] && grep -q "waiting to install it for .*R-2 waiting on its Stage 7 session (waited" <<< "$out" && ! grep -q "R-3" <<< "$out"'
# A pass that harvested the handoff has it in memory before writing it: its view is judged, not the file.
unwait
printf '{"version":1,"batch":"r","tickets":{"R-6":{"key":"R-6","state":"running","stage":"6/9"}}}\n' > "$T/queue.json"
out=$(DESK_MAINT_NOW=2026-10-27T09:16:40Z MAINT_MJS="$B/maintenance.mjs" QF="$T/queue.json" node --input-type=module -e '
  const { maintenance } = await import(process.env.MAINT_MJS);
  const view = { version: 1, batch: "r", tickets: { "R-6": { key: "R-6", state: "triaged", stage: "6/9", handoff: "pending", handoff_stage: "7" } } };
  console.log(JSON.stringify(await maintenance({ running: [], stop: () => ({ ok: false }), selfQueue: process.env.QF, selfView: view })));
' 2>&1)
check "#773 a handoff the pass holds in memory, not yet written, holds the install" '[ "$(calls install)" = 0 ] && grep -q "R-6 waiting on its Stage 7 session" <<< "$out"'
printf '{"version":1,"batch":"r","tickets":{}}\n' > "$T/queue.json"

# ---- AC5: the checkout off main, dirty, or with untracked files in the way --------------------
git -C "$T/desk-src" checkout -q -b side
step 2026-10-27T09:17:00Z
check "AC5 off main: nothing installed, the reason recorded" '[ "$(calls install)" = 0 ] && grep -q "is on side, not main" <<< "$out" && mlog | grep -q "release: ${new:0:12} not installed: .* is on side, not main"'
step 2026-10-27T09:18:00Z
check "AC5 the reason is recorded once per commit"          '! grep -q "release:" <<< "$out" && [ "$(mlog | grep -c "is on side")" = 1 ]'
git -C "$T/desk-src" checkout -q main
echo changed >> "$T/desk-src/install.sh"
step 2026-10-27T09:19:00Z
check "AC5 tracked changes: nothing installed, said"        '[ "$(calls install)" = 0 ] && grep -q "uncommitted changes to tracked files" <<< "$out"'
git -C "$T/desk-src" checkout -q -- install.sh
git -C "$T/desk-src" commit -q --allow-empty -m local
step 2026-10-27T09:20:00Z
check "AC5 local commits origin/main lacks: nothing installed, said" '[ "$(calls install)" = 0 ] && grep -q "has commits on main that ${new:0:12} does not" <<< "$out"'
git -C "$T/desk-src" reset -q --hard "$old"
upstream four added.txt; new=$(originhead)
echo mine > "$T/desk-src/added.txt"
step 2026-10-27T09:25:00Z
check "AC5 an untracked file an incoming commit writes blocks it, named" '[ "$(calls install)" = 0 ] && grep -q "untracked files the incoming commits would overwrite (added.txt)" <<< "$out" && [ "$(srchead)" = "$old" ]'
git -C "$T/desk-src" clean -fq -- added.txt

# ---- AC1: passed, nobody pushing, a clean main; unrelated untracked files do not block ----------
mkdir -p "$T/desk-src/.playwright-mcp" "$T/desk-src/docs/brand"
echo a > "$T/desk-src/.playwright-mcp/log.txt"; echo b > "$T/desk-src/docs/brand/logo.svg"
printf '{"version":1,"batch":"r","tickets":{"R-4":{"key":"R-4","state":"running","stage":"4/9"},"R-5":{"key":"R-5","state":"triaged"}}}\n' > "$T/queue.json"
# What installed.mjs restart says, in install.sh's section and again in its summary: one driver
# restarted, one left running mid-loop.
restart_said='  merge driver for r (pid 111): left running on the old code, it is mid-loop and may be merging; a supervisor tick moves it to the new code once it waits between loops
  merge driver for r batch b: restarted on the new code (pid 222 -> 333) for R-4'
printf '%s\n        %s\n' "$restart_said" "$restart_said" > "$T/install.out"
step 2026-10-27T09:26:00Z
rm "$T/install.out"
printf '{"version":1,"batch":"r","tickets":{}}\n' > "$T/queue.json"
check "#773 the install line names the running workers that pick it up" 'grep -q "installed, main.s tests check passed on it; running workers that pick it up on their next call: .*R-4;" <<< "$out" && ! grep -q "R-5" <<< "$out"'
check "DS-841 the install line says which merge driver it restarted, once, and not the one left running" 'grep -q "R-4; merge driver restarted on the new code, so its log.s .*merge driver exited 143.* is this restart: r batch b (pid 222 -> 333)\"" <<< "$out" && [ "$(grep -o "pid 222 -> 333" <<< "$out" | wc -l | tr -d " ")" = 1 ] && ! grep -q "pid 111" <<< "$out" && mlog | grep -q "merge driver restarted on the new code.*r batch b (pid 222 -> 333)"'
check "AC1 the checkout is fast-forwarded to origin/main's head" '[ "$(srchead)" = "$new" ]'
check "AC1 install.sh runs once with nothing on stdin"      '[ "$(calls install)" = 1 ] && grep -qx "installed args=--any-branch stdin=0" "$T/install.calls"'
check "DS-2008 AC4 install.sh is told it is desk's own release, and a run by hand is not" '[ "$(tr "\n" " " < "$T/install.env")" = "release= release=1 " ]'
check "AC1 installed.json names the new commit"             '[ "$(installed)" = "$new" ]'
check "AC1 the report and the log say so"                   'grep -q "release: desk-skills ${old:0:12} -> ${new:0:12} (3 merge(s) to main) installed" <<< "$out" && mlog | grep -q "release: desk-skills ${old:0:12} -> ${new:0:12}"'
check "AC5 the unrelated untracked files are left"          '[ -f "$T/desk-src/.playwright-mcp/log.txt" ] && [ -f "$T/desk-src/docs/brand/logo.svg" ]'
step 2026-10-27T09:27:00Z
check "AC1 the next pass has nothing to do"                 '[ "$(calls install)" = 1 ] && ! grep -q "release:" <<< "$out"'

# ---- AC6: two passes at once -------------------------------------------------------------------
upstream five; new=$(originhead)
sleep 300 & echo $! > "$T/holder"
mkdir -p "$T/maint/release.lock.d"; cat "$T/holder" > "$T/maint/release.lock.d/pid"
step 2026-10-27T09:40:00Z
check "AC6 while another pass holds the lock this one skips" '[ "$(calls install)" = 1 ] && grep -q "release: skipped, another pass is checking or installing desk-skills" <<< "$out"'
kill "$(cat "$T/holder")"; rm -r "$T/maint/release.lock.d"
DESK_MAINT_NOW=2026-10-27T09:41:00Z node "$B/maintenance.mjs" step > "$T/a.out" 2>&1 &
DESK_MAINT_NOW=2026-10-27T09:41:00Z node "$B/maintenance.mjs" step > "$T/b.out" 2>&1 &
wait
check "AC6 two passes at the same moment install once"      '[ "$(calls install)" = 2 ] && [ "$(installed)" = "$new" ]'

# ---- a head that has not passed installs the newest commit before it that has --------------------
# pass <commit>: its check passed; every other commit reads $T/check.state.
pass(){ echo success > "$T/check.$1"; }
echo cancelled > "$T/check.state"; inst=$(calls install); was=$new
upstream g0; g0=$(originhead); pass "$g0"; upstream g1; g1=$(originhead); pass "$g1"; upstream mid; mid=$(originhead); upstream head1; h=$(originhead)
: > "$T/check.calls"
step 2026-10-27T09:46:00Z
check "DS-754 AC1 a cancelled head installs the newest passing commit before it" '[ "$(srchead)" = "$g1" ] && [ "$(installed)" = "$g1" ] && [ "$(calls install)" = $((inst + 1)) ]'
check "DS-754 AC1 the line names it and says why the head was not" 'grep -q "release: desk-skills ${was:0:12} -> ${g1:0:12} (2 merge(s) to main) installed, main'"'"'s tests check passed on it; main'"'"'s head ${h:0:12} was not installed: its tests check was cancelled, and is read again next pass (cancelled)" <<< "$out"'
check "DS-754 AC1 checks are read newest first, and stop at the first that passed" '[ "$(tr "\n" " " < "$T/check.calls")" = "$h $mid $g1 " ]'
check "DS-754 AC2 a cancelled head raises no failure"       '[ "$(pushes)" = 0 ] && ! grep -q "check failed" <<< "$out" && ! mlog | grep -q "check failed (cancelled)"'
step 2026-10-27T09:47:00Z
check "DS-754 AC6 nothing after the installed commit passed: nothing installed, the installed version stays" '[ "$(calls install)" = $((inst + 1)) ] && grep -q "waiting for main'"'"'s tests check on it (cancelled), and no commit since the installed one passed it, so the installed version stays at ${g1:0:12}" <<< "$out" && [ "$(pushes)" = 0 ]'
pass "$h"
step 2026-10-27T09:48:00Z
check "DS-754 AC3 a successful re-run of the head installs it" '[ "$(installed)" = "$h" ] && grep -q "release: desk-skills ${g1:0:12} -> ${h:0:12} (2 merge(s) to main) installed, main'"'"'s tests check passed on it\"" <<< "$out"'

upstream g2; g2=$(originhead); pass "$g2"; upstream red; f=$(originhead); echo failure > "$T/check.$f"
step 2026-10-27T09:53:00Z
check "DS-754 AC4 a failed head pushes once, naming it, and the newest passing commit is installed" '[ "$(pushes)" = 1 ] && grep -q "release-failed-$f" <<< "$out" && grep -q "check failed (failure) on ${f:0:12}, so it was not installed; ${g2:0:12}, the newest commit before it whose check passed, is installed in its place when nothing blocks it" <<< "$out" && [ "$(installed)" = "$g2" ]'
check "DS-754 AC4 the install line says why the head was not" 'grep -q "${h:0:12} -> ${g2:0:12} (1 merge(s) to main) installed, main'"'"'s tests check passed on it; main'"'"'s head ${f:0:12} was not installed: its tests check failed (failure)" <<< "$out"'
inst=$(calls install)
step 2026-10-27T09:54:00Z
check "DS-754 AC4 a later pass keeps the push, logs the failure once and installs nothing more" '[ "$(pushes)" = 1 ] && [ "$(mlog | grep -c "check failed (failure) on ${f:0:12}")" = 1 ] && [ "$(calls install)" = "$inst" ]'

echo pending > "$T/check.state"
upstream g3; g3=$(originhead); pass "$g3"; upstream running; p=$(originhead)
step 2026-10-27T09:59:00Z
check "DS-754 AC5 a pending head installs the earlier passing commit" '[ "$(installed)" = "$g3" ] && grep -q "${g2:0:12} -> ${g3:0:12} (2 merge(s) to main) installed, .*main'"'"'s head ${p:0:12} was not installed: its tests check is still running (pending)" <<< "$out"'

echo cancelled > "$T/check.state"; inst=$(calls install)
upstream g4; g4=$(originhead); pass "$g4"; upstream head4; c=$(originhead)
printf '{"version":1,"batch":"r","tickets":{"R-9":{"key":"R-9","state":"running","stage":"7/9","session_id":"s-live"}}}\n' > "$T/queue.json"
step 2026-10-27T10:05:00Z
check "DS-754 AC7 a worker at Stage 7 holds the earlier commit's install too" '[ "$(calls install)" = "$inst" ] && [ "$(installed)" = "$g3" ] && grep -q "desk-skills main ${g4:0:12} passed its tests check; main'"'"'s head ${c:0:12} was not installed: .*; waiting to install it for .*R-9 at Stage 7" <<< "$out"'
printf '{"version":1,"batch":"r","tickets":{}}\n' > "$T/queue.json"
echo success > "$T/check.state"; inst=$(calls install)

# ---- a PR merged with a merge commit counts once: the line counts main's own commits ------------
was=$(installed)
git -C "$T/seed" checkout -q -b long
for i in 1 2 3; do git -C "$T/seed" commit -q --allow-empty -m "long $i"; done
git -C "$T/seed" checkout -q main; git -C "$T/seed" merge -q --no-ff -m "Merge pull request from long" long; git -C "$T/seed" push -q "$T/origin.git" main
upstream direct; new=$(originhead)
fp=$(git -C "$T/seed" rev-list --first-parent --count "$was..$new"); all=$(git -C "$T/seed" rev-list --count "$was..$new")
step 2026-10-27T10:10:00Z
check "a merge-commit history counts main's own commits, not each merged branch's" '[ "$fp" != "$all" ] && [ "$(installed)" = "$new" ] && grep -q "release: desk-skills ${was:0:12} -> ${new:0:12} ($fp merge(s) to main) installed" <<< "$out" && ! grep -q "($all " <<< "$out"'
inst=$(calls install)

# ---- the wait on Stage 7 sessions is bounded: 2 passes or 3 pending merges -----------------------
printf '{"version":1,"batch":"r","tickets":{"R-7":{"key":"R-7","state":"running","stage":"7/9","session_id":"s-live"}}}\n' > "$T/queue.json"
was=$(installed); upstream b1; b1=$(originhead)
step 2026-10-27T10:15:00Z
check "#1467 AC1 the first wait records when it started and the merges pending" '[ "$(calls install)" = "$inst" ] && [ "$(waiting since)" = 2026-10-27T10:15:00.000Z ] && [ "$(waiting merges)" = 1 ] && [ "$(waiting passes)" = 1 ] && grep -q "waiting to install it for .*R-7 at Stage 7 (waited 0m over 1 pass(es), 1 merge(s) pending; installs anyway past 2 passes or 3 pending merges)" <<< "$out"'
step 2026-10-27T10:20:00Z
check "#1467 AC1 the second pass still waits, and says how long it has" '[ "$(calls install)" = "$inst" ] && [ "$(waiting since)" = 2026-10-27T10:15:00.000Z ] && [ "$(waiting passes)" = 2 ] && grep -q "(waited 5m over 2 pass(es), 1 merge(s) pending;" <<< "$out"'
step 2026-10-27T10:25:00Z
check "#1467 AC2 past 2 passes it installs with the Stage 7 session running, and says what that session runs" '[ "$(installed)" = "$b1" ] && grep -q "release: desk-skills ${was:0:12} -> ${b1:0:12} (1 merge(s) to main) installed, main.s tests check passed on it; installed past the Stage 7 wait (waited 10m over 3 pass(es), 1 merge(s) pending) with .*R-7 at Stage 7 running: the scripts it has running stay on their release, and its next call to the bin runs this one" <<< "$out" && mlog | grep -q "installed past the Stage 7 wait (waited 10m over 3 pass(es)"'
check "#1467 AC3 it is one ordinary install, and the wait is cleared" '[ "$(calls install)" = $((inst + 1)) ] && [ -z "$(waiting since)" ]'
was=$(installed); upstream m1; upstream m2; upstream m3; m3=$(originhead)
step 2026-10-27T10:30:00Z
check "#1467 AC2 three pending merges install at once, on the first pass that would wait" '[ "$(installed)" = "$m3" ] && [ "$(calls install)" = $((inst + 2)) ] && grep -q "${was:0:12} -> ${m3:0:12} (3 merge(s) to main) installed, .*installed past the Stage 7 wait (waited 0m over 1 pass(es), 3 merge(s) pending)" <<< "$out"'
# An install past the bound that fails keeps the wait, so the next pass tries again at once.
was=$(installed); upstream w1 waitblock.txt; w1=$(originhead); echo mine > "$T/desk-src/waitblock.txt"
step 2026-10-27T10:35:00Z; step 2026-10-27T10:40:00Z; step 2026-10-27T10:45:00Z
check "#1467 AC2 a failed install past the bound keeps the wait it had" '[ "$(installed)" = "$was" ] && grep -q "not installed: .*waitblock.txt" <<< "$out" && [ "$(waiting since)" = 2026-10-27T10:35:00.000Z ] && [ "$(waiting passes)" = 2 ]'
rm "$T/desk-src/waitblock.txt"
step 2026-10-27T10:50:00Z
check "#1467 AC2 the next pass installs at once, the wait counted from its start" '[ "$(installed)" = "$w1" ] && grep -q "installed past the Stage 7 wait (waited 15m over 3 pass(es), 1 merge(s) pending)" <<< "$out" && [ -z "$(waiting since)" ]'
printf '{"version":1,"batch":"r","tickets":{}}\n' > "$T/queue.json"
inst=$(calls install)

# ---- DS-1167 AC1: a Stage 7 row nothing can still push from is not waited on ----------------------
# A running row whose session is not in the registry, one whose session's pid has exited, and one
# waiting on its Stage 7 session whose PR has merged: the install goes ahead at once, naming each.
sh -c 'exit 0' & dead=$!; wait "$dead"
printf '[{"sessionId":"s-live","pid":%s},{"sessionId":"s-dead","pid":%s}]\n' "$$" "$dead" > "$T/agents.json"
echo MERGED > "$T/pr.41"
printf '{"version":1,"batch":"r","tickets":{"R-10":{"key":"R-10","state":"running","stage":"7/9","session_id":"s-gone"},"R-11":{"key":"R-11","state":"running","stage":"7/9","session_id":"s-dead"},"R-12":{"key":"R-12","state":"triaged","stage":"6/9","handoff":"pending","handoff_stage":"7","draft_pr":41}}}\n' > "$T/queue.json"
upstream d1; d1=$(originhead)
step 2026-10-27T10:55:00Z
check "DS-1167 AC1 rows with no live process or a merged PR do not hold the install, and each is named" \
  '[ "$(installed)" = "$d1" ] && [ "$(calls install)" = $((inst + 1)) ] && [ -z "$(waiting since)" ] && grep -q "installed, main.s tests check passed on it; not waited on, as nothing of theirs can still push: [^ ]* R-10 (no live session), [^ ]* R-11 (session pid $dead exited), [^ ]* R-12 (PR #41 merged)" <<< "$out" && ! grep -q "waiting to install" <<< "$out"'
inst=$(calls install)
printf '{"version":1,"batch":"r","tickets":{"R-13":{"key":"R-13","state":"running","stage":"7/9","session_id":"s-live","draft_pr":42},"R-12":{"key":"R-12","state":"triaged","stage":"6/9","handoff":"pending","handoff_stage":"7","draft_pr":41}}}\n' > "$T/queue.json"
upstream d2; refetch
step 2026-10-27T10:56:00Z
check "DS-1167 AC1 a live session with an open PR still holds it, and the merged one is named as not waited on" \
  '[ "$(calls install)" = "$inst" ] && grep -q "waiting to install it for [^ ]* R-13 at Stage 7 (waited 0m over 1 pass(es), 1 merge(s) pending; installs anyway past 2 passes or 3 pending merges); not waited on, as nothing of theirs can still push: [^ ]* R-12 (PR #41 merged)" <<< "$out"'
unwait; touch "$T/registry.down"
printf '{"version":1,"batch":"r","tickets":{"R-14":{"key":"R-14","state":"running","stage":"7/9","session_id":"s-gone"}}}\n' > "$T/queue.json"
step 2026-10-27T10:57:00Z
check "DS-1167 AC1 a registry that cannot be read keeps a running row" '[ "$(calls install)" = "$inst" ] && grep -q "waiting to install it for [^ ]* R-14 at Stage 7" <<< "$out" && ! grep -q "not waited on" <<< "$out"'
rm "$T/registry.down"; unwait
# A worker the registry does not list yet but whose log is still being written, and one with no session
# recorded, hold a worker by desk-q's own rule (workerLive), so the release waits on both.
mkdir -p "$T/state/logs"; echo working > "$T/state/logs/R-15.log"
printf '{"version":1,"batch":"r","tickets":{"R-15":{"key":"R-15","state":"running","stage":"7/9","session_id":"s-new"},"R-16":{"key":"R-16","state":"running","stage":"7/9"}}}\n' > "$T/queue.json"
step 2026-10-27T10:57:30Z
check "DS-1167 AC1 a just-started worker the registry does not list yet, and a row with no session, still hold it" \
  '[ "$(calls install)" = "$inst" ] && grep -q "waiting to install it for [^ ]* R-15 at Stage 7, [^ ]* R-16 at Stage 7" <<< "$out" && ! grep -q "not waited on" <<< "$out"'
rm "$T/state/logs/R-15.log"; unwait
printf '{"version":1,"batch":"r","tickets":{}}\n' > "$T/queue.json"

# ---- DS-1167 AC2: the release installs the clean clone, never the source checkout ------------------
# With a clean clone in <desk home>/src, the release fetches, fast-forwards and installs it, and the
# source checkout, dirty or not, is left as it is.
git clone -q -b main "$T/origin.git" "$T/desk/src"; git -C "$T/desk/src" reset -q --hard "$(installed)"
echo changed >> "$T/desk-src/install.sh"; src_was=$(srchead)
refetch; step 2026-10-27T10:58:00Z
d2=$(originhead)
check "DS-1167 AC2 the clone is fast-forwarded and installed while the source checkout has uncommitted changes" \
  '[ "$(installed)" = "$d2" ] && [ "$(git -C "$T/desk/src" rev-parse HEAD)" = "$d2" ] && [ "$(calls install)" = $((inst + 1)) ] && [ "$(srchead)" = "$src_was" ] && grep -q "^changed$" "$T/desk-src/install.sh"'
git -C "$T/desk-src" checkout -q -- install.sh

# ---- DS-1126 AC4: a later head that fails in the same red spell keeps the spell's push key -------
# A head still pending drops the push; the next head failing, with no pass between, brings back the
# same key (the supervisor has it as sent), its text naming the new head. A head that passes ends the spell.
# pushof <field>: that field of the step's one push.
pushof(){ node -e 'console.log((JSON.parse(process.argv[1]).push[0] ?? {})[process.argv[2]] ?? "")' "$out" "$1"; }
upstream r1; r1=$(originhead); echo failure > "$T/check.$r1"; refetch; step 2026-10-27T10:58:10Z
check "DS-1126 AC4 main's first failed head is pushed under its own key" '[ "$(pushes)" = 1 ] && grep -q "release-failed-$r1" <<< "$out"'
# ---- DS-732: the notified head's check re-run to green ends the notice (releaseState's failure, which the
# Health screen's desk row shows), though a Stage 7 wait holds the install.
# notified: the sha release.json's failure notice names, or nothing.
notified(){ node -e 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).notified?.sha ?? "") } catch { console.log("") }' "$T/maint/release.json"; }
check "DS-732 the failed head is the notice" '[ "$(notified)" = "$r1" ]'
inst=$(calls install); echo success > "$T/check.$r1"
printf '{"version":1,"batch":"r","tickets":{"R-17":{"key":"R-17","state":"running","stage":"7/9","session_id":"s-live"}}}\n' > "$T/queue.json"
refetch; step 2026-10-27T10:58:12Z
check "DS-732 a green re-run on the notified head clears the notice and its push while the Stage 7 wait holds the install" \
  '[ "$(calls install)" = "$inst" ] && grep -q "waiting to install it for [^ ]* R-17 at Stage 7" <<< "$out" && [ -z "$(notified)" ] && [ "$(pushes)" = 0 ]'
# Back as it was: r1 failed and notified, nothing waiting, for the spell checks below.
printf '{"version":1,"batch":"r","tickets":{}}\n' > "$T/queue.json"; unwait
echo failure > "$T/check.$r1"; refetch; step 2026-10-27T10:58:14Z
check "DS-732 r1 failing again is the notice again" '[ "$(notified)" = "$r1" ] && [ "$(pushof key)" = "release-failed-$r1" ]'
upstream r2; r2=$(originhead); echo pending > "$T/check.$r2"; refetch; step 2026-10-27T10:58:20Z
check "DS-1126 AC4 while main's newest head is pending the push drops out" '[ "$(pushes)" = 0 ]'
upstream r3; r3=$(originhead); echo failure > "$T/check.$r3"; refetch; step 2026-10-27T10:58:30Z
check "DS-1126 AC4 a later head failing with no pass between keeps the first failure's key, naming the new head" \
  '[ "$(pushes)" = 1 ] && [ "$(pushof key)" = "release-failed-$r1" ] && grep -qF "check failed (failure) on ${r3:0:12}" <<< "$(pushof text)"'
upstream r4; r4=$(originhead); echo success > "$T/check.$r4"; refetch; step 2026-10-27T10:58:40Z
upstream r5; r5=$(originhead); echo failure > "$T/check.$r5"; refetch; step 2026-10-27T10:58:50Z
check "DS-1126 AC4 a head failing after main passed again starts a new spell, under its own key" '[ "$(installed)" = "$r4" ] && [ "$(pushes)" = 1 ] && [ "$(pushof key)" = "release-failed-$r5" ]'
# A commit above the notified head whose check cannot be read may hide a pass, so a failure past it is a new spell.
upstream r6; r6=$(originhead); : > "$T/check.$r6"
upstream r7; r7=$(originhead); echo failure > "$T/check.$r7"; refetch; step 2026-10-27T10:58:55Z
check "DS-1126 AC4 a head failing past an unread check above the notified one starts a new spell" '[ "$(pushes)" = 1 ] && [ "$(pushof key)" = "release-failed-$r7" ]'

# ---- DS-1359 AC3: commits whose waiting tests run a newer push replaced ----------------------------
# Pushes to main share one concurrency group, so a waiting run a newer push replaces is cancelled before
# any job starts: its commit has no tests check (or, at most, a cancelled one). Read through gh api and
# the real jq: the head's run is in progress, the two before it were replaced, and the one before passed.
upstream s1; s1=$(originhead); upstream x1; x1=$(originhead); upstream x2; x2=$(originhead); upstream hd; hd=$(originhead)
printf '{"check_runs":[{"name":"tests","status":"completed","conclusion":"success","started_at":"2026-12-04T09:00:00Z"}]}\n' > "$T/runs.$s1"
printf '{"check_runs":[{"name":"tests","status":"completed","conclusion":"cancelled","started_at":null}]}\n' > "$T/runs.$x2"
printf '{"check_runs":[{"name":"tests","status":"in_progress","conclusion":null,"started_at":"2026-12-04T09:20:00Z"}]}\n' > "$T/runs.$hd"
: > "$T/check.calls"; refetch
out=$(DESK_RELEASE_CHECK_CMD='' DESK_MAINT_NOW=2026-10-27T10:59:00Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1359 AC3 replaced commits are passed over and the newest first-parent commit whose tests check passed is installed" \
  '[ "$(installed)" = "$s1" ] && grep -q -- "-> ${s1:0:12} (.*) installed, .*main.s head ${hd:0:12} was not installed: its tests check is still running (pending)" <<< "$out"'
check "DS-1359 AC3 each commit is read through gh api, newest first, stopping at the one that passed" '[ "$(tr "\n" " " < "$T/check.calls")" = "$hd $x2 $x1 $s1 " ]'
inst=$(calls install)

# ---- DS-1309: only a commit the macOS lane passed is installed ------------------------------------
# lane <commit>: the macOS lane passed it; every other commit reads $T/macos.state, none from here.
lane(){ echo success > "$T/macos.$1"; }
echo none > "$T/macos.state"; echo success > "$T/check.state"; was=$(installed)
upstream k1; k1=$(originhead); lane "$k1"; upstream k2; upstream k3; k3=$(originhead)
refetch; step 2026-10-27T10:59:10Z
check "DS-1309 AC1 a head the lane has not passed installs the newest commit it has, and says which" \
  '[ "$(installed)" = "$k1" ] && grep -q "${was:0:12} -> ${k1:0:12} (.*) installed, main.s tests check passed on it; main.s head ${k3:0:12} was not installed: the macOS lane has not passed it, and ${k1:0:12} is the newest commit it has passed" <<< "$out"'
step 2026-10-27T10:59:20Z
check "DS-1309 AC2 no commit since the last release passed the lane: nothing installed, waiting on macOS" \
  '[ "$(installed)" = "$k1" ] && grep -q "release: desk-skills main ${k3:0:12} is ahead of the installed ${k1:0:12}; waiting on macOS: the macOS lane has passed no commit since the installed one, so the installed version stays at ${k1:0:12}" <<< "$out"'
lane "$k3"
step 2026-10-27T10:59:30Z
check "DS-1309 AC3 the lane green on a newer commit installs that commit" \
  '[ "$(installed)" = "$k3" ] && grep -q "${k1:0:12} -> ${k3:0:12} (2 merge(s) to main) installed, main.s tests check passed on it\"" <<< "$out"'
# A head whose tests check did not pass, the newest commit whose did not passed by the lane, and below
# it one the lane passed whose tests check failed: the commit below that, passed by both, is installed.
upstream n0; n0=$(originhead); lane "$n0"; upstream n1; n1=$(originhead); lane "$n1"; echo failure > "$T/check.$n1"
upstream n2; n2=$(originhead); upstream n3; n3=$(originhead); echo cancelled > "$T/check.$n3"
refetch; step 2026-10-27T10:59:40Z
check "DS-1309 AC1 past the tests check's pick, a commit is installed only where both passed" \
  '[ "$(installed)" = "$n0" ] && grep -q "${k3:0:12} -> ${n0:0:12} (1 merge(s) to main) installed, main.s tests check passed on it; main.s head ${n3:0:12} was not installed: its tests check was cancelled, and is read again next pass (cancelled); nor was ${n2:0:12}: the macOS lane has not passed it, and ${n0:0:12} is the newest commit it has passed" <<< "$out"'
# Through gh and the real jq: a run whose shards all passed counts; a plan-only success does not.
upstream q1; q1=$(originhead); upstream q2; q2=$(originhead); upstream q3; q3=$(originhead)
printf '[{"databaseId":502,"headSha":"%s"},{"databaseId":501,"headSha":"%s"},{"databaseId":400,"headSha":"%s"}]\n' "$q2" "$q1" "$k1" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS plan","conclusion":"success"},{"name":"macOS shard 1/2","conclusion":"success"},{"name":"macOS shard 2/2","conclusion":"success"}]}\n' > "$T/jobs.501"
printf '{"jobs":[{"name":"macOS plan","conclusion":"success"},{"name":"macOS shard ${{ matrix.shard }}/${{ matrix.of }}","conclusion":"skipped"}]}\n' > "$T/jobs.502"
: > "$T/ghrun.calls"; refetch
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-27T10:59:50Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1309 a plan-only success is passed over, and the commit whose shards all passed is installed" \
  '[ "$(installed)" = "$q1" ] && grep -q "main.s head ${q3:0:12} was not installed: the macOS lane has not passed it, and ${q1:0:12} is the newest commit it has passed" <<< "$out"'
check "DS-1309 the runs are listed once a step, and only the runs on commits walked have their jobs read" '[ "$(tr "\n" " " < "$T/ghrun.calls")" = "run list run view 502 run view 501 " ]'
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-27T10:59:55Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1309 a run's verdict is kept, so the next pass reads no jobs again, and waits on macOS" \
  '[ "$(tr "\n" " " < "$T/ghrun.calls")" = "run list run view 502 run view 501 run list run list completed " ] && grep -q "waiting on macOS: the macOS lane has passed no commit since the installed one" <<< "$out" && [ "$(installed)" = "$q1" ]'

# ---- DS-1429 AC2: a macOS run with a shard that timed out is the lane failing, that shard named ----
# Newest first: a run replaced while waiting (no shard ran), then one on q3 whose shard 1 was cancelled
# at its 40 minutes while shard 2 passed, and one on q2 that failed outright, older.
printf '[{"databaseId":703,"headSha":"%s","conclusion":"cancelled"},{"databaseId":702,"headSha":"%s","conclusion":"cancelled"},{"databaseId":701,"headSha":"%s","conclusion":"failure"}]\n' "$q3" "$q3" "$q2" > "$T/macos-done.json"
printf '{"jobs":[{"name":"macOS plan","conclusion":"success","startedAt":"2026-12-08T12:27:52Z","completedAt":"2026-12-08T12:28:02Z"},{"name":"macOS shard ${{ matrix.shard }}/${{ matrix.of }}","conclusion":"cancelled","startedAt":null,"completedAt":null}]}\n' > "$T/jobs.703"
printf '{"jobs":[{"name":"macOS plan","conclusion":"success","startedAt":"2026-12-08T12:27:52Z","completedAt":"2026-12-08T12:28:02Z"},{"name":"macOS shard 1/2","conclusion":"cancelled","startedAt":"2026-12-08T12:29:46Z","completedAt":"2026-12-08T13:10:11Z"},{"name":"macOS shard 2/2","conclusion":"success","startedAt":"2026-12-08T12:30:07Z","completedAt":"2026-12-08T13:05:03Z"}]}\n' > "$T/jobs.702"
: > "$T/ghrun.calls"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-27T10:59:56Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1429 AC2 a run cancelled by a shard's timeout is reported as the lane failing, with that shard named, not as pending" \
  'grep -q "release: desk-skills main ${q3:0:12} is ahead of the installed ${q1:0:12}; waiting on macOS: the macOS lane failed: macOS shard 1/2 timed out at 40 min in run 702 on ${q3:0:12}, and it has passed no commit since the installed one, so the installed version stays at ${q1:0:12}" <<< "$out" && [ "$(installed)" = "$q1" ]'
check "DS-1429 AC2 the release step records which shard timed out, in release.json and the maintenance log" \
  '[ "$(mwait)" = "$q1 702 macOS shard 1/2: timed out at 40 min" ] && grep -q "release: ${q3:0:12} not installed: the macOS lane failed: macOS shard 1/2 timed out at 40 min in run 702" <<< "$(mlog)"'
check "DS-1429 AC2 the replaced run is passed over, and the older failure is not read" '[ "$(tr "\n" " " < "$T/ghrun.calls")" = "run list run list completed run view 703 run view 702 " ]'
: > "$T/ghrun.calls"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-27T10:59:57Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1429 AC2 a read run's shards are kept, so the next pass reads no jobs again and says the same" \
  '[ "$(tr "\n" " " < "$T/ghrun.calls")" = "run list run list completed " ] && grep -q "the macOS lane failed: macOS shard 1/2 timed out at 40 min in run 702" <<< "$out" && [ "$(grep -c "macOS lane failed" <<< "$(mlog)")" = 1 ]'
printf '{"jobs":[{"name":"macOS shard 1/2","conclusion":"failure","startedAt":"2026-12-08T12:29:46Z","completedAt":"2026-12-08T12:39:11Z"},{"name":"macOS shard 2/2","conclusion":"cancelled","startedAt":"2026-12-08T12:30:07Z","completedAt":"2026-12-08T12:31:03Z"}]}\n' > "$T/jobs.701"
printf '[{"databaseId":701,"headSha":"%s","conclusion":"failure"}]\n' "$q2" > "$T/macos-done.json"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-27T10:59:58Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1429 AC2 a shard that failed is named as failed, and one cancelled short of the timeout is not named" \
  'grep -q "the macOS lane failed: macOS shard 1/2 failed in run 701 on ${q2:0:12}, and it has" <<< "$out"'
# A newer run on q3 that succeeded plan-only (its shards skipped): it ran no shard, so it neither clears
# nor masks the older run's failed shard, which is still named.
printf '[{"databaseId":704,"headSha":"%s","conclusion":"success"},{"databaseId":701,"headSha":"%s","conclusion":"failure"}]\n' "$q3" "$q2" > "$T/macos-done.json"
printf '{"jobs":[{"name":"macOS plan","conclusion":"success","startedAt":"2026-12-08T12:27:52Z","completedAt":"2026-12-08T12:28:02Z"},{"name":"macOS shard ${{ matrix.shard }}/${{ matrix.of }}","conclusion":"skipped","startedAt":null,"completedAt":null}]}\n' > "$T/jobs.704"
: > "$T/ghrun.calls"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-27T10:59:58.150Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1429 AC2 a newer plan-only success that ran no shard does not mask an older run's failed shard" \
  'grep -q "the macOS lane failed: macOS shard 1/2 failed in run 701 on ${q2:0:12}, and it has" <<< "$out" && [ "$(mwait)" = "$q1 701 macOS shard 1/2: failed" ] && [ "$(tr "\n" " " < "$T/ghrun.calls")" = "run list run list completed run view 704 " ]'
# A newer run on q3 whose shards ran and passed: only the lane's newest run with shards names one, so
# the older failure is dropped.
printf '[{"databaseId":705,"headSha":"%s","conclusion":"success"},{"databaseId":704,"headSha":"%s","conclusion":"success"},{"databaseId":701,"headSha":"%s","conclusion":"failure"}]\n' "$q3" "$q3" "$q2" > "$T/macos-done.json"
printf '{"jobs":[{"name":"macOS shard 1/2","conclusion":"success","startedAt":"2026-12-08T18:29:46Z","completedAt":"2026-12-08T19:01:11Z"},{"name":"macOS shard 2/2","conclusion":"success","startedAt":"2026-12-08T18:30:07Z","completedAt":"2026-12-08T19:03:03Z"}]}\n' > "$T/jobs.705"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-27T10:59:58.300Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1429 AC2 only the lane's newest run with shards names one: one whose shards passed since drops the older failure" \
  'grep -q "waiting on macOS: the macOS lane has passed no commit since the installed one" <<< "$out" && [ "$(mwait)" = "$q1 none" ]'
# Since DS-1494 a run tests the commit its shard jobs' names end with, not always its head. A newer run
# on q3 whose shards tested the installed q1 and failed: that failure is not what holds q2 and q3, so it
# is passed over and the run whose shards passed still stands.
printf '[{"databaseId":706,"headSha":"%s","conclusion":"failure"},{"databaseId":705,"headSha":"%s","conclusion":"success"}]\n' "$q3" "$q3" > "$T/macos-done.json"
printf '{"jobs":[{"name":"macOS shard 1/2 on %s","conclusion":"failure","startedAt":"2026-12-09T00:29:46Z","completedAt":"2026-12-09T00:39:11Z"},{"name":"macOS shard 2/2 on %s","conclusion":"success","startedAt":"2026-12-09T00:30:07Z","completedAt":"2026-12-09T01:03:03Z"}]}\n' "$q1" "$q1" > "$T/jobs.706"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-27T10:59:58.400Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1429 AC2 a newer run whose shards tested the installed commit names no shard, whatever its head" \
  'grep -q "waiting on macOS: the macOS lane has passed no commit since the installed one" <<< "$out" && [ "$(mwait)" = "$q1 none" ]'
# One on q3 whose shards tested q2 and failed is named with q2, the commit it tested, not its head.
printf '[{"databaseId":707,"headSha":"%s","conclusion":"failure"},{"databaseId":706,"headSha":"%s","conclusion":"failure"},{"databaseId":705,"headSha":"%s","conclusion":"success"}]\n' "$q3" "$q3" "$q3" > "$T/macos-done.json"
printf '{"jobs":[{"name":"macOS shard 1/2 on %s","conclusion":"failure","startedAt":"2026-12-09T06:29:46Z","completedAt":"2026-12-09T06:39:11Z"},{"name":"macOS shard 2/2 on %s","conclusion":"success","startedAt":"2026-12-09T06:30:07Z","completedAt":"2026-12-09T07:03:03Z"}]}\n' "$q2" "$q2" > "$T/jobs.707"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-27T10:59:58.500Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1429 AC2 a shard is named with the commit it tested, not the run's head" \
  'grep -q "the macOS lane failed: macOS shard 1/2 failed in run 707 on ${q2:0:12}, and it has" <<< "$out" && [ "$(mwait)" = "$q1 707 macOS shard 1/2: failed" ]'
# main's check holds the release (nothing after the installed commit passed it), so macOS no longer does.
echo cancelled > "$T/check.state"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-27T10:59:58.600Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1429 AC3 a pass that finds something other than macOS holding the release ends the wait on macOS" \
  'grep -q "no commit since the installed one passed it" <<< "$out" && [ -z "$(mwait)" ] && [ "$(installed)" = "$q1" ]'
echo success > "$T/check.state"
lane "$q3"; echo success > "$T/macos.state"
refetch; step 2026-10-27T10:59:59Z
check "DS-1429 AC3 the release that installs a newer commit ends the wait on macOS" '[ "$(installed)" = "$q3" ] && [ -z "$(mwait)" ]'
# A wait left naming the installed commit, with main at that commit: nothing to release, so no wait.
node -e 'const f = process.argv[1], fs = require("fs"); const s = JSON.parse(fs.readFileSync(f, "utf8")); s.macos_wait = { base: process.argv[2], head: process.argv[2], since: "2026-10-26T00:00:00.000Z", fault: null }; fs.writeFileSync(f, JSON.stringify(s))' "$T/maint/release.json" "$q3"
step 2026-10-27T10:59:59.500Z
check "DS-1429 AC3 a pass with nothing to release ends a wait on macOS left behind" '[ "$(installed)" = "$q3" ] && [ -z "$(mwait)" ]'
inst=$(calls install)

# ---- AC8: the maintenance window open ----------------------------------------------------------
upstream six; new=$(originhead)
printf '{"week":"x","phase":"draining","since":"2026-10-27T10:59:00.000Z","window":"Mon 06:30 UTC"}\n' > "$T/maint/maintenance.json"
printf '{"version":1,"batch":"r","tickets":{"R-2":{"key":"R-2","state":"running","stage":"3/9"}}}\n' > "$T/queue.json"
step 2026-10-27T11:00:00Z
check "AC8 an open window: the auto-release does nothing"   '[ "$(calls install)" = "$inst" ] && ! grep -q "release:" <<< "$out" && grep -q "maintenance: draining" <<< "$out"'

# ---- DS-1494: the macOS lane passed a commit whose tests run on main was cancelled ----------------
# d1 the lane passed, its tests run cancelled by a later push; p1 above it passed tests but not the
# lane; the head is still pending. Nothing passed both, so nothing installs until d1's tests re-run.
rm -f "$T/maint/maintenance.json"; printf '{"version":1,"batch":"r","tickets":{}}\n' > "$T/queue.json"
echo none > "$T/macos.state"; echo pending > "$T/check.state"; echo busy > "$T/rerun.state"; was=$(installed)
upstream d1; d1=$(originhead); lane "$d1"; echo cancelled > "$T/check.$d1"
upstream p1; p1=$(originhead); pass "$p1"; upstream hd2; hd2=$(originhead)
: > "$T/rerun.calls"; refetch; step 2026-10-28T08:50:00Z
check "DS-1494 AC1 while a tests run on main is queued or running, the re-run waits and is not counted" \
  '[ "$(cat "$T/rerun.calls")" = "$d1" ] && grep -q "release: main.s tests run on ${d1:0:12}, .* is re-run once no tests run on main is queued or running" <<< "$out"'
: > "$T/rerun.calls"; echo rerun > "$T/rerun.state"
step 2026-10-28T09:00:00Z
check "DS-1494 AC1 the cancelled tests run of a commit the lane passed is re-run" \
  '[ "$(installed)" = "$was" ] && [ "$(cat "$T/rerun.calls")" = "$d1" ] && grep -q "release: re-ran main.s tests run on ${d1:0:12}, which the macOS lane passed, and whose tests check has not passed (cancelled), once; it installs once that passes" <<< "$out"'
step 2026-10-28T09:10:00Z
check "DS-1494 AC1 it is re-run once" '[ "$(calls rerun)" = 1 ] && ! grep -q "re-ran" <<< "$out"'
step 2026-10-28T20:49:00Z
# fyi: the needs-you state folder the item and finding land in (release-watch.mjs fyiState: this repo's batch here).
fyi(){ find "$HOME/.desk-autopilot" -name "$1" 2>/dev/null | head -1; }
check "DS-1494 AC3 DS-1594 AC2 under 12 hours stalled: nothing is raised" '! grep -q "raised" <<< "$out" && [ -z "$(fyi findings.jsonl)" ]'
step 2026-10-28T20:50:00Z
check "DS-1494 AC3 DS-1594 AC2 12 hours with nothing installable raises a serious finding and a needs-you item naming what each candidate lacks" \
  'grep -q "release: raised a serious desk finding and a needs-you item: desk-skills main ${hd2:0:12} has been ahead of the installed ${was:0:12} for 12h 0m with no commit that passed both .*: ${p1:0:12}, the newest commit whose tests check passed, lacks the macOS lane; ${d1:0:12}, passed by the macOS lane, lacks a passing tests check (cancelled, re-run once)" <<< "$out"'
check "DS-1594 AC2 the stall names the cause release.json records: the wait on macOS" \
  'grep -q "release.json records the wait on macOS since .*: the macOS lane has passed no commit since" <<< "$out"'
check "DS-1494 AC3 the finding is serious and the item is on the needs-you list" \
  'grep -q "serious: releases stopped" "$(fyi findings.jsonl)" && grep -q "lacks the macOS lane" "$(fyi asks.json)" && grep -q "release.json records the wait on macOS" "$(fyi asks.json)"'
step 2026-10-29T09:10:00Z
check "DS-1494 AC3 raised once" '! grep -q "raised" <<< "$out" && [ "$(wc -l < "$(fyi findings.jsonl)" | tr -d " ")" = 1 ]'
pass "$d1"; step 2026-10-29T09:20:00Z
check "DS-1494 AC1 once the re-run passes, that commit is installed" '[ "$(installed)" = "$d1" ] && ! grep -q "\"stall\"" "$T/maint/release.json"'

# DS-1494 AC2 through gh and the real jq: a scheduled run on main's head e2 tested e1, the newest commit
# whose tests check passed, and its shard jobs' names say so.
upstream e1; e1=$(originhead); pass "$e1"; upstream e2; e2=$(originhead)
printf '[{"databaseId":601,"headSha":"%s"}]\n' "$e2" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS plan","conclusion":"success"},{"name":"macOS shard 1/2 on %s","conclusion":"success"},{"name":"macOS shard 2/2 on %s","conclusion":"success"}]}\n' "$e1" "$e1" > "$T/jobs.601"
: > "$T/ghrun.calls"; refetch
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-29T09:30:00Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1494 AC2 a lane run on a newer head that tested an older commit passes the commit it tested" \
  '[ "$(installed)" = "$e1" ] && [ "$(tr "\n" " " < "$T/ghrun.calls")" = "run list run view 601 " ]'

# ---- DS-1522: a macOS run re-run under the same id is read again ---------------------------------
# kept <id>: release.json's macos_runs verdict for run <id> ("none" when nothing is kept for it).
kept(){ node -e 'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).macos_runs ?? {}; const v = r[process.argv[2]]; console.log(v == null ? "none" : String(v.pass))' "$T/maint/release.json" "$1"; }
upstream r1; r1=$(originhead); pass "$r1"
# Attempt 1 failed a shard: its verdict, not passed, is kept.
printf '[{"databaseId":801,"headSha":"%s","attempt":1,"updatedAt":"2026-12-10T01:40:00Z"}]\n' "$r1" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS plan","status":"completed","conclusion":"success"},{"name":"macOS shard 1/2 on %s","status":"completed","conclusion":"failure"},{"name":"macOS shard 2/2 on %s","status":"completed","conclusion":"success"}]}\n' "$r1" "$r1" > "$T/jobs.801"
: > "$T/ghrun.calls"; refetch
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-29T09:40:00Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1522 a failed attempt 1 is cached as not passed, and nothing is installed" '[ "$(installed)" = "$e1" ] && [ "$(kept 801)" = false ]'
# Attempt 2 under way, a shard still running: nothing is kept for the run, and it is read again next pass.
printf '[{"databaseId":801,"headSha":"%s","attempt":2,"updatedAt":"2026-12-10T02:10:00Z"}]\n' "$r1" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS plan","status":"completed","conclusion":"success"},{"name":"macOS shard 1/2 on %s","status":"in_progress","conclusion":""},{"name":"macOS shard 2/2 on %s","status":"completed","conclusion":"success"}]}\n' "$r1" "$r1" > "$T/jobs.801"
: > "$T/ghrun.calls"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-29T09:41:00Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1522 AC1 a new attempt has its jobs read again" '[ "$(grep -c "run view 801" "$T/ghrun.calls")" = 1 ]'
check "DS-1522 AC2 a run with a job still running caches nothing, passed or failed" '[ "$(installed)" = "$e1" ] && [ "$(kept 801)" = none ]'
: > "$T/ghrun.calls"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-29T09:42:00Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1522 AC2 the running run is read again next pass" '[ "$(grep -c "run view 801" "$T/ghrun.calls")" = 1 ] && [ "$(kept 801)" = none ]'
# Attempt 2 passed with every shard green: the next release check installs its commit (the recurrence check).
printf '[{"databaseId":801,"headSha":"%s","attempt":2,"updatedAt":"2026-12-10T02:50:00Z"}]\n' "$r1" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS plan","status":"completed","conclusion":"success"},{"name":"macOS shard 1/2 on %s","status":"completed","conclusion":"success"},{"name":"macOS shard 2/2 on %s","status":"completed","conclusion":"success"}]}\n' "$r1" "$r1" > "$T/jobs.801"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-29T09:43:00Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1522 AC3 a failed attempt 1 cached, then a passing attempt 2: the next release check installs that commit" '[ "$(installed)" = "$r1" ] && [ "$(kept 801)" = "$r1" ]'
# A verdict cached at attempt 1 with attempt 2 passing, and no read in between, is replaced too.
upstream r2; r2=$(originhead); pass "$r2"
printf '[{"databaseId":802,"headSha":"%s","attempt":1,"updatedAt":"2026-12-10T07:40:00Z"}]\n' "$r2" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS shard 1/2 on %s","status":"completed","conclusion":"failure"},{"name":"macOS shard 2/2 on %s","status":"completed","conclusion":"success"}]}\n' "$r2" "$r2" > "$T/jobs.802"
refetch; out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-29T09:50:00Z node "$B/maintenance.mjs" step 2>&1)
printf '[{"databaseId":802,"headSha":"%s","attempt":2,"updatedAt":"2026-12-10T08:50:00Z"}]\n' "$r2" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS shard 1/2 on %s","status":"completed","conclusion":"success"},{"name":"macOS shard 2/2 on %s","status":"completed","conclusion":"success"}]}\n' "$r2" "$r2" > "$T/jobs.802"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-29T09:51:00Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1522 AC1 a cached failed verdict whose run passed a later attempt is replaced, and the commit installed" '[ "$(installed)" = "$r2" ] && [ "$(kept 802)" = "$r2" ]'

# The failure kept for a run (macos_faults) is read again at its next attempt too.
upstream r3; r3=$(originhead); pass "$r3"; echo '[]' > "$T/macos-runs.json"
printf '[{"databaseId":903,"headSha":"%s","conclusion":"failure","attempt":1,"updatedAt":"2026-12-10T13:40:00Z"}]\n' "$r3" > "$T/macos-done.json"
printf '{"jobs":[{"name":"macOS shard 1/2 on %s","status":"completed","conclusion":"failure","startedAt":"2026-12-10T13:00:00Z","completedAt":"2026-12-10T13:10:00Z"},{"name":"macOS shard 2/2 on %s","status":"completed","conclusion":"success","startedAt":"2026-12-10T13:00:00Z","completedAt":"2026-12-10T13:30:00Z"}]}\n' "$r3" "$r3" > "$T/jobs.903"
refetch; out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-29T10:00:00Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1522 a failed attempt 1 is named as the lane failing" '[ "$(mwait)" = "$r2 903 macOS shard 1/2: failed" ]'
printf '[{"databaseId":903,"headSha":"%s","conclusion":"success","attempt":2,"updatedAt":"2026-12-10T14:40:00Z"}]\n' "$r3" > "$T/macos-done.json"
printf '{"jobs":[{"name":"macOS shard 1/2 on %s","status":"completed","conclusion":"success","startedAt":"2026-12-10T14:00:00Z","completedAt":"2026-12-10T14:10:00Z"},{"name":"macOS shard 2/2 on %s","status":"completed","conclusion":"success","startedAt":"2026-12-10T13:00:00Z","completedAt":"2026-12-10T13:30:00Z"}]}\n' "$r3" "$r3" > "$T/jobs.903"
out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-29T10:01:00Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1522 AC1 the failure kept for a run is replaced once a later attempt passes" '[ "$(mwait)" = "$r2 none" ]'

# ---- DS-1525: gh's GH_DEBUG git echoes through desk's gh wrapper never become a verdict ----------
# viawrapper <time>: one step with desk's gh wrapper first on PATH, running the stub gh as the real one.
viawrapper(){ out=$(PATH="$B/gh-shim:$PATH" DESK_REAL_GH="$T/bin/gh" DESK_GH_LOG_DIR="$T/ghlog" DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW="$1" node "$B/maintenance.mjs" step 2>&1); }
echo '[]' > "$T/macos-done.json"
upstream g1; g1=$(originhead); pass "$g1"
printf '[{"databaseId":1001,"headSha":"%s","attempt":1,"updatedAt":"2026-12-10T08:30:00Z"}]\n' "$g1" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS shard 1/2 on %s","status":"completed","conclusion":"success"},{"name":"macOS shard 2/2 on %s","status":"completed","conclusion":"success"}]}\n' "$g1" "$g1" > "$T/jobs.1001"
refetch; viawrapper 2026-10-29T10:10:00Z
check "DS-1525 AC4 a gh run view through the wrapper, gh echoing its git commands under GH_DEBUG, caches the tested commit and installs it (the recurrence check)" \
  '[ "$(calls ghdebug)" = 1 ] && [ "$(kept 1001)" = "$g1" ] && [ "$(installed)" = "$g1" ]'
# A line on stdout that is not a commit, head, skipped or pending is unread: nothing kept, read again next pass.
upstream g2; g2=$(originhead); pass "$g2"
printf '[{"databaseId":1002,"headSha":"%s","attempt":1,"updatedAt":"2026-12-10T09:30:00Z"}]\n' "$g2" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS shard 1/2 on %s","status":"completed","conclusion":"success"}]}\n' "$g2" > "$T/jobs.1002"
echo '[git config --get-regexp ^remote\..*\.gh-resolved$]' > "$T/stdout.noise"
refetch; viawrapper 2026-10-29T10:20:00Z
check "DS-1525 AC2 a run view whose stdout is not a commit caches nothing and installs nothing" '[ "$(kept 1002)" = none ] && [ "$(installed)" = "$g1" ]'
# A verdict an older desk cached from that line is read again, not trusted.
node -e 'const f = process.argv[1], fs = require("fs"); const s = JSON.parse(fs.readFileSync(f, "utf8")); s.macos_runs = { ...s.macos_runs, 1002: { stamp: "picked:1@2026-12-10T09:30:00Z", pass: "[git config --get-regexp ^remote\\..*\\.gh-resolved$]" } }; fs.writeFileSync(f, JSON.stringify(s))' "$T/maint/release.json"
rm "$T/stdout.noise"; viawrapper 2026-10-29T10:21:00Z
check "DS-1525 AC2 a kept verdict that is not a commit is read again, and the commit installed" '[ "$(kept 1002)" = "$g2" ] && [ "$(installed)" = "$g2" ]'
# With no wrapper to strip them (GH_DEBUG set for gh directly), the echoes reach the release's stderr: only stdout is read.
upstream g3; g3=$(originhead); pass "$g3"
printf '[{"databaseId":1003,"headSha":"%s","attempt":1,"updatedAt":"2026-12-10T10:30:00Z"}]\n' "$g3" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS shard 1/2 on %s","status":"completed","conclusion":"success"},{"name":"macOS shard 2/2 on %s","status":"completed","conclusion":"success"}]}\n' "$g3" "$g3" > "$T/jobs.1003"
dbg=$(calls ghdebug); refetch
out=$(GH_DEBUG=1 DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW=2026-10-29T10:30:00Z node "$B/maintenance.mjs" step 2>&1)
check "DS-1525 AC2 with the git echoes on gh's stderr, the release reads stdout only, caches the tested commit and installs it" \
  '[ "$(calls ghdebug)" = $((dbg+1)) ] && [ "$(kept 1003)" = "$g3" ] && [ "$(installed)" = "$g3" ]'

# ---- DS-1565: a run that tested a commit other than its head, and what an older desk kept of it --------
# remember <id> <JSON>: release.json's macos_runs keeps that for run <id>.
remember(){ node -e 'const f = process.argv[1], fs = require("fs"); const s = JSON.parse(fs.readFileSync(f, "utf8")); s.macos_runs = { ...s.macos_runs, [process.argv[2]]: JSON.parse(process.argv[3]) }; fs.writeFileSync(f, JSON.stringify(s))' "$T/maint/release.json" "$1" "$2"; }
release(){ out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW="$1" node "$B/maintenance.mjs" step 2>&1); }
upstream h1; h1=$(originhead); pass "$h1"; upstream h2; h2=$(originhead); pass "$h2"
printf '[{"databaseId":1101,"headSha":"%s","attempt":1,"updatedAt":"2026-12-10T11:30:00Z"}]\n' "$h2" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS plan","status":"completed","conclusion":"success"},{"name":"macOS picked shard 1/2 on %s","status":"completed","conclusion":"success"},{"name":"macOS picked shard 2/2 on %s","status":"completed","conclusion":"success"}]}\n' "$h1" "$h1" > "$T/jobs.1101"
remember 1101 true
refetch; release 2026-10-29T10:40:00Z
check "DS-1565 AC2 AC3 AC4 the pick a run tested is installed, not its head, though a desk from before the pick kept the run as its head's pass" \
  '[ "$(installed)" = "$h1" ] && [ "$(kept 1101)" = "$h1" ]'
upstream h3; h3=$(originhead); pass "$h3"
printf '[{"databaseId":1102,"headSha":"%s","attempt":1,"updatedAt":"2026-12-10T12:30:00Z"}]\n' "$h3" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS picked shard 1/1 on %s","status":"completed","conclusion":"success"}]}\n' "$h2" > "$T/jobs.1102"
remember 1102 '{"stamp":"1@2026-12-10T12:30:00Z","pass":false}'
refetch; release 2026-10-29T10:50:00Z
check "DS-1565 AC2 a verdict kept by a desk that did not know the picked shards is read again" '[ "$(installed)" = "$h2" ]'
# The lane failing on a pick: its picked shard is named, with the pick and not the run's head.
upstream h4; h4=$(originhead); pass "$h4"; echo '[]' > "$T/macos-runs.json"
printf '[{"databaseId":1103,"headSha":"%s","conclusion":"failure","attempt":1,"updatedAt":"2026-12-10T13:30:00Z"}]\n' "$h4" > "$T/macos-done.json"
printf '{"jobs":[{"name":"macOS picked shard 1/1 on %s","status":"completed","conclusion":"failure","startedAt":"2026-12-10T13:00:00Z","completedAt":"2026-12-10T13:10:00Z"}]}\n' "$h3" > "$T/jobs.1103"
refetch; release 2026-10-29T10:51:00Z
check "DS-1565 AC2 a picked shard that failed is named as the lane failing, on the pick" \
  '[ "$(mwait)" = "$h2 1103 macOS picked shard 1/1: failed" ] && grep -q "macOS picked shard 1/1 failed in run 1103 on ${h3:0:12}" <<< "$out"'

# ---- DS-1594: a desk whose lane has run without a pass it can count dispatches the lane on main's newest tested commit
# DESK_RELEASE_MACOS_SHARD stands in for the shard names an older desk knows: one from before
# `macOS picked shard` counts `macOS shard` only. Run 1201 on k1 tested the pick h3 and passed, which
# that desk cannot count, so it waits on macOS with nothing to install.
old_desk(){ out=$(DESK_RELEASE_MACOS_SHARD='^macOS shard' DESK_RELEASE_MACOS_CMD='' DESK_MAINT_NOW="$1" node "$B/maintenance.mjs" step 2>&1); }
# since <time>: release.json's wait on macOS began then.
since(){ node -e 'const f = process.argv[1], fs = require("fs"); const s = JSON.parse(fs.readFileSync(f, "utf8")); s.macos_wait = { ...s.macos_wait, since: process.argv[2] }; fs.writeFileSync(f, JSON.stringify(s))' "$T/maint/release.json" "$1"; }
dispatched(){ node -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).macos_dispatch; console.log(d ? d.sha : "")' "$T/maint/release.json"; }
echo '[]' > "$T/macos-done.json"; inst=$(installed)
upstream k1; k1=$(originhead); echo pending > "$T/check.$k1"
printf '[{"databaseId":1201,"headSha":"%s","attempt":1,"updatedAt":"2026-12-11T18:50:00Z"}]\n' "$k1" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS plan","status":"completed","conclusion":"success"},{"name":"macOS picked shard 1/1 on %s","status":"completed","conclusion":"success"}]}\n' "$h3" > "$T/jobs.1201"
refetch; old_desk 2026-10-29T10:52:00Z; since 2026-10-29T05:00:00Z
old_desk 2026-10-29T10:59:00Z
check "DS-1594 AC1 under 6 hours on macOS: no dispatch" '[ "$(calls dispatch)" = 0 ] && [ "$(installed)" = "$inst" ] && grep -q "waiting on macOS" <<< "$out"'
old_desk 2026-10-29T11:01:00Z
check "DS-1963 AC1 past 6 hours with main's head untested, the lane is dispatched on the newest commit whose tests check passed" \
  '[ "$(cat "$T/dispatch.calls")" = "workflow run nightly-macos.yml --ref main -f sha=$h4" ] && [ "$(dispatched)" = "$h4" ] && mlog | grep -q "release: dispatched the macOS lane (nightly-macos.yml) on ${h4:0:12}, main.s newest commit whose tests check passed"'
old_desk 2026-10-29T11:01:30Z
check "DS-1963 AC1 once while that commit stays the newest" '[ "$(calls dispatch)" = 1 ]'
pass "$k1"; old_desk 2026-10-29T11:02:00Z
check "DS-1594 AC1 AC3 an older desk that cannot count a passed picked-shard run dispatches the lane on main's head once its tests check passed, and logs it" \
  '[ "$(tail -1 "$T/dispatch.calls")" = "workflow run nightly-macos.yml --ref main -f sha=$k1" ] && [ "$(dispatched)" = "$k1" ] && [ "$(installed)" = "$inst" ] && mlog | grep -q "release: dispatched the macOS lane (nightly-macos.yml) on ${k1:0:12}, main.s newest commit whose tests check passed"'
old_desk 2026-10-29T11:12:00Z
check "DS-1594 AC1 once per commit" '[ "$(calls dispatch)" = 2 ] && ! grep -q "dispatched" <<< "$out"'
upstream k2; k2=$(originhead); pass "$k2"; touch "$T/dispatch.down"; refetch; old_desk 2026-10-29T11:20:00Z
check "DS-1594 AC1 a dispatch that fails is said, and not recorded" '[ "$(calls dispatch)" = 2 ] && [ "$(dispatched)" = "$k1" ] && grep -q "could not dispatch the macOS lane" <<< "$out"'
rm "$T/dispatch.down"; old_desk 2026-10-29T11:21:00Z
check "DS-1594 AC1 a new head is dispatched once more" '[ "$(calls dispatch)" = 3 ] && [ "$(dispatched)" = "$k2" ]'
# stalled <since> [base]: the stall began then and is raised again; with a base, the lane's dispatch was behind that one.
stalled(){ node -e 'const f = process.argv[1], fs = require("fs"); const s = JSON.parse(fs.readFileSync(f, "utf8")); s.stall = { ...s.stall, since: process.argv[2] }; delete s.stall.raised; if (process.argv[3]) s.macos_dispatch.base = process.argv[3]; fs.writeFileSync(f, JSON.stringify(s))' "$T/maint/release.json" "$1" "${2:-}"; }
stalled 2026-10-28T23:00:00Z; old_desk 2026-10-29T11:21:30Z
check "DS-1594 AC2 the stall names the lane's dispatch behind the installed base" \
  'grep -q "has been ahead of the installed ${inst:0:12} .*The release dispatched the macOS lane on ${k2:0:12} at " <<< "$out"'
stalled 2026-10-28T23:00:00Z 0000000000000000000000000000000000000000; old_desk 2026-10-29T11:21:40Z
check "DS-1594 AC2 a dispatch behind another installed base is not named as the cause" \
  'grep -q "has been ahead of the installed ${inst:0:12}" <<< "$out" && ! grep -q "The release dispatched" <<< "$out"'
# This desk counts the picked shard (its verdict kept as an older desk kept one, so read again) and installs the pick.
remember 1201 true; release 2026-10-29T11:22:00Z
check "DS-1594 this desk counts the picked shard and installs the pick, with no dispatch" '[ "$(installed)" = "$h3" ] && [ "$(calls dispatch)" = 3 ]'

# ---- A run whose shard timed out has the shards that did not pass re-run, once ------------------------
# lane <id> <attempt> <sha> [other]: the lane's runs, newest first: `other` (a run as JSON), then this finished one.
lane(){ printf '[%s{"databaseId":%s,"headBranch":"main","headSha":"%s","status":"completed","attempt":%s}]\n' "${4:+$4,}" "$1" "$3" "$2" > "$T/macos-live.json"; }
# timedout <id> <attempt> <sha> <shard 3's conclusion>: the lane's newest finished run, its shard 2 timed out.
timedout(){ lane "$1" "$2" "$3"; printf '[{"databaseId":%s,"headSha":"%s","conclusion":"cancelled","attempt":%s,"updatedAt":"2026-12-12T10:%s0:00Z"}]\n' "$1" "$3" "$2" "$2" > "$T/macos-done.json"
  printf '{"jobs":[{"name":"macOS shard 1/3 on %s","status":"completed","conclusion":"success","startedAt":"2026-12-12T09:00:00Z","completedAt":"2026-12-12T09:25:00Z"},{"name":"macOS shard 2/3 on %s","status":"completed","conclusion":"cancelled","startedAt":"2026-12-12T09:00:00Z","completedAt":"2026-12-12T09:40:20Z"},{"name":"macOS shard 3/3 on %s","status":"completed","conclusion":"%s","startedAt":"2026-12-12T09:00:00Z","completedAt":"2026-12-12T09:20:00Z"}]}\n' "$3" "$3" "$3" "$4" > "$T/jobs.$1"; }
rerunof(){ node -e 'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).macos_rerun; console.log(r ? r.run : "")' "$T/maint/release.json"; }
upstream s1; s1=$(originhead); pass "$s1"; echo '[]' > "$T/macos-runs.json"; inst=$(installed)
timedout 1301 1 "$s1" success
lane 1301 1 "$s1" '{"databaseId":1302,"headBranch":"fix/x","headSha":"0000000","status":"in_progress","attempt":1}'
refetch; release 2026-10-29T12:00:00Z
check "DS-1954 AC4 with another run of the lane in progress, on any branch, no re-run joins it, and the release says it waits" \
  '[ "$(calls shardrerun)" = 0 ] && [ -z "$(rerunof)" ] && grep -q "the shards of macOS run 1301 on ${s1:0:12} that did not pass (macOS shard 2/3) are re-run once no macOS run is queued or running" <<< "$out"'
lane 1301 1 "$s1"; touch "$T/shardrerun.down"; refetch; release 2026-10-29T12:01:00Z
check "DS-1954 AC4 a re-run that fails is said, and not recorded" '[ -z "$(rerunof)" ] && grep -q "could not re-run the shards of macOS run 1301" <<< "$out"'
rm "$T/shardrerun.down"; refetch; release 2026-10-29T12:02:00Z
check "DS-1954 AC4 the shards that did not pass are re-run, only those, and it is logged" \
  '[ "$(cat "$T/shardrerun.calls")" = "run rerun 1301 --failed" ] && [ "$(rerunof)" = 1301 ] && [ "$(installed)" = "$inst" ] && mlog | grep -q "release: re-ran the shards of macOS run 1301 on ${s1:0:12} that did not pass (macOS shard 2/3), once"'
refetch; release 2026-10-29T12:03:00Z
check "DS-1954 AC4 a list still showing the first attempt starts no second re-run" '[ "$(calls shardrerun)" = 1 ] && [ "$(mwait)" = "$inst 1301 macOS shard 2/3: timed out at 40 min" ]'
timedout 1301 2 "$s1" success; refetch; release 2026-10-29T12:50:00Z
check "DS-1954 AC4 a second attempt that times out is not re-run" '[ "$(calls shardrerun)" = 1 ] && [ "$(mwait)" = "$inst 1301 macOS shard 2/3: timed out at 40 min" ]'
timedout 1303 2 "$s1" success; refetch; release 2026-10-29T12:51:00Z
check "DS-1954 AC4 nor is one another computer re-ran" '[ "$(calls shardrerun)" = 1 ]'
timedout 1304 1 "$s1" failure; refetch; release 2026-10-29T12:52:00Z
check "DS-1954 AC4 a failed shard beside a timed-out one is re-run with it" \
  '[ "$(calls shardrerun)" = 2 ] && grep -q "macOS run 1304 on ${s1:0:12} that did not pass (macOS shard 2/3, macOS shard 3/3), once" <<< "$out"'
printf '[{"databaseId":1305,"headSha":"%s","conclusion":"failure","attempt":1,"updatedAt":"2026-12-12T11:00:00Z"}]\n' "$s1" > "$T/macos-done.json"
printf '{"jobs":[{"name":"macOS shard 1/1 on %s","status":"completed","conclusion":"failure","startedAt":"2026-12-12T10:30:00Z","completedAt":"2026-12-12T10:50:00Z"}]}\n' "$s1" > "$T/jobs.1305"
lane 1305 1 "$s1"; refetch; release 2026-10-29T12:53:00Z
check "DS-1954 AC4 a run that only failed is not re-run" '[ "$(calls shardrerun)" = 2 ] && [ "$(mwait)" = "$inst 1305 macOS shard 1/1: failed" ]'
# A stalled dispatch waits while the re-run is unfinished: run 1306, on the uninstalled s1, passed no shard this older desk knows.
printf '[{"databaseId":1306,"headSha":"%s","attempt":1,"updatedAt":"2026-12-12T11:30:00Z"}]\n' "$s1" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS picked shard 1/1 on %s","status":"completed","conclusion":"success"}]}\n' "$s1" > "$T/jobs.1306"
lane 1305 1 "$s1" '{"databaseId":1304,"headBranch":"main","headSha":"0000000","status":"queued","attempt":2}'
since 2026-10-29T05:00:00Z; old_desk 2026-10-29T12:54:00Z
check "DS-1954 AC4 a stalled release dispatches no run while the re-run is queued" '[ "$(calls dispatch)" = 3 ] && grep -q "once the re-run of macOS run 1304 finishes" <<< "$out"'
lane 1305 1 "$s1"; old_desk 2026-10-29T12:55:00Z
check "DS-1954 AC4 and dispatches one once it finishes" '[ "$(calls dispatch)" = 4 ] && [ "$(dispatched)" = "$s1" ]'
# The re-run does not hang on the release: a run is re-run with its commit installed and nothing to release.
remember 1306 true; release 2026-10-29T12:56:00Z; timedout 1307 1 "$s1" success; refetch; release 2026-10-29T12:57:00Z
check "DS-1954 AC4 with main's head installed, its timed-out run is still re-run" \
  '[ "$(installed)" = "$s1" ] && [ "$(calls shardrerun)" = 3 ] && [ "$(rerunof)" = 1307 ] && grep -q "release: re-ran the shards of macOS run 1307 on ${s1:0:12}" <<< "$out"'
# One commit's run times out, times out again, and a later run on it passes.
upstream s2; s2=$(originhead); pass "$s2"; echo '[]' > "$T/macos-runs.json"
timedout 1308 1 "$s2" success; refetch; release 2026-10-29T13:00:00Z
check "DS-1963 AC5 a timed-out lane on the only new commit installs nothing, and its shard is re-run" \
  '[ "$(installed)" = "$s1" ] && [ "$(rerunof)" = 1308 ] && [ "$(calls shardrerun)" = 4 ]'
timedout 1308 2 "$s2" success; refetch; release 2026-10-29T13:50:00Z
check "DS-1963 AC3 once its re-run times out too, the release re-runs nothing and names the shard that ran out of time" \
  '[ "$(installed)" = "$s1" ] && [ "$(calls shardrerun)" = 4 ] && grep -q "the macOS lane failed: macOS shard 2/3 timed out at 40 min in run 1308 on ${s2:0:12}" <<< "$out"'
printf '[{"databaseId":1308,"headSha":"%s","attempt":3,"updatedAt":"2026-12-12T14:30:00Z"}]\n' "$s2" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS shard 1/3 on %s","status":"completed","conclusion":"success"},{"name":"macOS shard 2/3 on %s","status":"completed","conclusion":"success"},{"name":"macOS shard 3/3 on %s","status":"completed","conclusion":"success"}]}\n' "$s2" "$s2" "$s2" > "$T/jobs.1308"
refetch; release 2026-10-29T14:40:00Z
check "DS-1963 AC5 the lane then passing on that commit, the release installs it" '[ "$(installed)" = "$s2" ] && [ -z "$(mwait)" ]'

# ---- DS-2008: what install.sh tells a person about the macOS lane, through gh and the real jq ----------
# Runs newest first: 1402 on s4 tested s3 (its shards say so), 1401 on s2 is older than the answer.
handsrc="$T/hand-src"; git clone -q -b main "$T/origin.git" "$handsrc"
hand(){ out=$(DESK_RELEASE_MACOS_CMD='' DESK_MAINT_DIR="$T/hand-maint" node "$B/maintenance.mjs" macos-warning "$handsrc" 2>&1); rc=$?; }
upstream s3; s3=$(originhead); upstream s4; s4=$(originhead); git -C "$handsrc" pull -q --ff-only origin main
printf '[{"databaseId":1402,"headSha":"%s","attempt":1,"updatedAt":"2026-12-13T10:00:00Z"},{"databaseId":1401,"headSha":"%s","attempt":1,"updatedAt":"2026-12-13T04:00:00Z"}]\n' "$s4" "$s2" > "$T/macos-runs.json"
printf '{"jobs":[{"name":"macOS picked shard 1/1 on %s","status":"completed","conclusion":"success"}]}\n' "$s3" > "$T/jobs.1402"
: > "$T/ghrun.calls"; hand
check "DS-2008 AC1 the head the lane has not passed is named with the newest commit it has, one a newer run tested" \
  '[ $rc -eq 0 ] && [ "$out" = "the macOS tests have not passed ${s4:0:12}, which is installed anyway; the newest commit they have passed is ${s3:0:12}" ]'
check "DS-2008 the runs are listed once, and one older than the answer is not read" '[ "$(tr "\n" " " < "$T/ghrun.calls")" = "run list run view 1402 " ]'
check "DS-2008 reading it writes no release state" '[ ! -e "$T/hand-maint" ]'
git -C "$handsrc" checkout -q --detach "$s3"; hand
check "DS-2008 AC2 a commit a run on a newer head tested has passed: nothing is said" '[ $rc -eq 0 ] && [ -z "$out" ]'
git -C "$handsrc" checkout -q main; echo '[]' > "$T/macos-runs.json"; hand
check "DS-2008 with no commit passed, it says none was found" '[ "$out" = "the macOS tests have not passed ${s4:0:12}, which is installed anyway; no commit on main they have passed was found" ]'
echo 'HTTP 502' > "$T/macos-runs.json"; hand
check "DS-2008 AC3 runs that cannot be read are said, not taken as a fail" \
  '[ $rc -eq 0 ] && grep -q "^the macOS tests could not be checked on ${s4:0:12}, which is installed anyway: the macOS lane.s runs could not be read (HTTP 502)$" <<< "$out"'

echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
