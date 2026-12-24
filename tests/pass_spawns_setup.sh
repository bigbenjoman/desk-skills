# shellcheck shell=bash
# Sourced by every tests/test_pass_spawns*.sh suite: tests/pass_setup.sh picked up, then the state the
# parts share. They were one suite, whose sections ran in order and read what the sections before them
# left: X-1's batch with its running X-9, which holds one of the repo's worker slots from then on; the
# cloud workers' stub claude and gh, and a login that trusts the checkout; and, later, X-3's and X-2's
# batches. The part that holds a section builds its state with these helpers, and a part that starts
# after it rebuilds the same state with them, with no check of its own. Not a suite:
# tests/run.sh runs only tests/test_*.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"
pick_up

# pass.mjs --batch X-1, with no queue or state exported: X-9 and X-11 queued in X-1's batch, and one
# pass. The worktree setup and the worker it starts write the queue and state they resolve.
spawns_x1_batch(){
unset DESK_QUEUE DESK_AUTOPILOT_STATE DESK_BATCH
export DESK_REPO_OVERRIDE=acme/widgets
X1Q="$DESK_HOME/repos/acme__widgets/batches/X-1/queue.json"; X1S="$HOME/.desk-autopilot/acme__widgets/batches/X-1"
STQ="$DESK_HOME/repos/acme__widgets/queue.json"
cat > "$T/desk/bin/setup-worktree.sh" <<EOF
node "$B/desk-env-cli.mjs" paths | grep -E '^DESK_(QUEUE|STATE)=' > "$T/x1-setup"
mkdir -p "$T/wt/\$2"; echo "[setup-worktree] steps=config:1,checkout:2,install:41"; echo "[setup-worktree] worktree=$T/wt/\$2"; echo "[setup-worktree] branch=\$3"
EOF
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; else node "$B/desk-env-cli.mjs" paths | grep -E '^DESK_(QUEUE|STATE)=' > "$T/x1-spawn"; echo "[spawn] ticket=\$1"; fi
EOF
q --batch X-1 init x1; q --batch X-1 add X-9; q --batch X-1 set X-9 state=triaged
# X-11's worktree is left from a setup that did not finish: setup-worktree.sh completes it, install included.
mkdir -p "$T/wt/X-11"; : > "$T/wt/X-11/.desk-setup-incomplete"; q --batch X-1 add X-11; q --batch X-1 set X-11 state=triaged
out=$(node "$B/pass.mjs" --batch X-1 2>&1)
# The stub worker leaves no log, process or registry entry: X-9's start reads as still under way however
# long the suite runs, not as one that never came up.
q --batch X-1 set X-9 running_at=2099-01-01T00:00:00.000Z
}
# A field of a ticket in X-1's queue.
x1field(){ DESK_QUEUE="$X1Q" field "$@"; }

# Where the opening sections (tests/test_pass_spawns.sh) leave a part that starts after them: an old CI
# waiting marker in the memory ladder, and X-1's batch built by one pass, its X-9 running and X-11 done.
spawns_after_opening(){
  export DESK_CONFIG="$T/config.md"
  MT="$DESK_HOME/memory-turns"; mkdir -p "$MT"
  printf '{"side":"ci","since":%s,"at":%s,"why":"12.0G available","pid":%s}\n' "$(( ($(date +%s) - 300) * 1000 ))" "$(( ($(date +%s) - 60) * 1000 ))" "$$" > "$MT/ci.json"
  spawns_x1_batch
  q --batch X-1 set X-11 state=done session_id=null
}

# The installed desk release, a full commit, with no checkout recorded: a cloud session starts only with one.
spawns_installed(){ printf '{ "commit": "%s", "dirty": false, "at": "2026-11-28T10:00:00Z", "from": null }\n' "$(printf 'd%.0s' {1..40})" > "$DESK_HOME/installed.json"; }
# Exercise the existing cloud state machine with a simulated qualified adapter, after spawns_cloud_stubs.
# All subprocesses keep the offline stub. The production hold has separate coverage.
spawns_cloud_qualified(){
  export DESK_TEST_CLOUD_STUB="$T/stub/claude"
  export NODE_OPTIONS="${NODE_OPTIONS:-} --import=$S/cloud-fixture-hook.mjs"
}
# The cloud workers' stub claude and gh (tests/test_pass_spawns_cloud.sh), which every section after
# them ran with until it wrote its own.
# The stub claude answers --cloud with the recorded output (tests/fixtures/cloud/).
spawns_cloud_stubs(){
spawns_installed
# DS-1480: a cloud session starts only in the repo's own environment, named by its id, on a CLI whose
# --help lists --environment.
grep -q '^| Cloud environment |' "$T/config.md" || printf '\n## 3b. Cloud\n| Field | Recommended | Your setting |\n|---|---|---|\n| Cloud environment | `none` | `widgets (env_01Widgets)` |\n' >> "$T/config.md"
cat > "$T/stub/claude" <<EOF
#!/bin/sh
[ "\$1" = auth ] && { printf '{"loggedIn":true,"email":"%s@example.com"}\n' "\$(basename "\${CLAUDE_CONFIG_DIR:-default}")"; exit 0; }
[ "\$1" = --help ] && { echo '  --environment <environment_id>  Create a cloud session in this environment'; exit 0; }
if [ "\$1" = --cloud ]; then
  printf '%s' "\$2" > "$T/cloud-prompt"
  printf '%s|%s\n' "\$3" "\$4" > "$T/cloud-name"
  printf '%s' "\${CLAUDE_CONFIG_DIR-unset}" > "$T/cloud-login"
  [ -e "$T/cloud-fail" ] && { cat "$S/fixtures/cloud/print-refused.txt" >&2; exit 1; }
  [ -e "$T/cloud-mode-fail" ] && { cat "$S/fixtures/cloud/mode-refused.txt" >&2; exit 1; }
  # This test script holds the queue lock from the session's start, so the pass's writes after it are refused.
  if [ -e "$T/lock-after-cloud" ]; then mkdir "\$DESK_QUEUE.lock"; echo $$ > "\$DESK_QUEUE.lock/pid"; fi
  cat "$S/fixtures/cloud/created.txt"; exit 0
fi
# A follow-up to a session: recorded, and answered as the CLI queues one.
if [ "\$1" = -p ] && [ "\$3" = --cloud ]; then
  (shift 3; IFS='|'; printf '%s\n' "\$*") >> "$T/cloud-sent"
  printf '%s\n' "\$2" >> "$T/cloud-sent-msg"
  printf '%s' "\${CLAUDE_CONFIG_DIR-unset}" > "$T/cloud-send-login"
  # A failure file with text in it is the CLI's error for that send; an empty one is a refusal.
  [ -s "$T/cloud-send-fail" ] && { cat "$T/cloud-send-fail" >&2; exit 1; }
  [ -e "$T/cloud-send-fail" ] && { cat "$S/fixtures/cloud/stream-json-refused.txt" >&2; exit 1; }
  cat "$S/fixtures/cloud/send-json.json"; exit 0
fi
echo '[{"sessionId": "live-1"}]'
EOF
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
# DS-1246: desk's gh wrapper holding a read for an empty bucket, exit 75: the PR list, or the branch read.
[ "\$1 \$2" = "pr list" ] && [ -e "$T/cloud-held-prs" ] && { echo "desk gh wrapper: this background read was not sent" >&2; exit 75; }
[ "\$1" = api ] && [ -e "$T/cloud-held-branch" ] && case "\$2" in */branches/*) echo "desk gh wrapper: this background read was not sent" >&2; exit 75 ;; esac
[ "\$1 \$2" = "pr list" ] && [ -e "$T/cloud-prs.json" ] && cat "$T/cloud-prs.json"
[ "\$1" = api ] && [ -e "$T/cloud-push-fail" ] && case "\$2" in */branches/*) echo 'gh: Server Error (HTTP 502)' >&2; exit 1 ;; esac
[ "\$1" = api ] && [ -e "$T/cloud-push" ] && case "\$2" in */branches/*) cat "$T/cloud-push" ;; esac
# A cloud PR's commits, body and comments: none of them, unless a test writes its own.
case "\$*" in "pr view "*body,commits,comments*) if [ -e "$T/cloud-view.json" ]; then cat "$T/cloud-view.json"; else echo '{"body":"","commits":[],"comments":[]}'; fi ;; esac
# issue-1552: the PR a fix try was sent for, read for its state and head.
case "\$*" in "pr view "*"--json number,state,headRefOid"*) [ -e "$T/cloud-fixpr.json" ] && cat "$T/cloud-fixpr.json" ;; esac
# DS-1915: the checks at an unfinished cloud PR's head, a read of their own.
case "\$*" in "pr view "*"--json headRefOid,statusCheckRollup") if [ -e "$T/cloud-view.json" ]; then cat "$T/cloud-view.json"; fi ;; esac
# Its head read just before a fix try goes out to a cloud session: "x", unless a test writes its own.
case "\$*" in "pr view "*"--json headRefOid") if [ -e "$T/cloud-head.json" ]; then cat "$T/cloud-head.json"; else echo '{"headRefOid":"x"}'; fi ;; esac
# issue-1779: its body alone, read just before a Closes line is added to it: none, unless a test writes one.
case "\$*" in "pr view "*"--json body") [ -e "$T/cloud-body.json" ] && cat "$T/cloud-body.json" ;; esac
# Its body and comments read again just before they are edited: as first read, unless a test changes them.
case "\$*" in "pr view "*"--json body,comments") if [ -e "$T/cloud-live.json" ]; then cat "$T/cloud-live.json"; elif [ -e "$T/cloud-view.json" ]; then cat "$T/cloud-view.json"; fi ;; esac
# issue-1743: a new writer's PR read for a comment saying its leased push was refused: none, unless a test writes its own.
case "\$*" in "pr view "*"--json comments") if [ -e "$T/cloud-comments.json" ]; then cat "$T/cloud-comments.json"; else echo '{"comments":[]}'; fi ;; esac
exit 0
EOF
chmod +x "$T/stub/claude" "$T/stub/gh"
}

# The login's .claude.json once it trusts the checkout, as the cloud workers' sections leave it: a
# cloud start in a later section would otherwise be routed to this computer.
spawns_trust_checkout(){
  CL_MAIN=$(node --input-type=module -e "import { repoRoot } from '$B/desk-env.mjs'; console.log(repoRoot())")
  node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ projects: { [process.argv[2]]: { hasTrustDialogAccepted: true } } }))' "$HOME/.claude.json" "$CL_MAIN"
}

# The config.md grants the recoveries' RC section (tests/test_pass_spawns_settlements.sh) adds, git-push
# and pr-open, which every section after it ran with.
spawns_rc_grants(){
node -e 'const f = process.argv[1], fs = require("fs"); fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/^(\| `autopilot-workers` .*\n)/m, "$1| `git-push` | Push | `yes` | `yes` |\n| `pr-open` | Open a PR | `yes` | `yes` |\n"))' "$T/config.md"
}

# X-3's and X-2's batches, each one ticket started by a pass --batch whose worktree setup names its
# database: X-3's migrate went through, X-2's failed (tests/test_pass_spawns_settlements.sh, DS-431).
# The recoveries build them with DESK_QUEUE set to a scratch queue of their own, so they are not this
# repo's batches under DESK_HOME and hold none of its worker slots: a part that rebuilds them sets one first.
spawns_x3_batch(){
cat > "$T/desk/bin/setup-worktree.sh" <<EOF
mkdir -p "$T/wt/\$2"; echo "[setup-worktree] worktree=$T/wt/\$2"; echo "[setup-worktree] branch=\$3"
echo "[setup-worktree] database=widgets_x_70"
EOF
q --batch X-3 init x3; q --batch X-3 add X-70; q --batch X-3 set X-70 state=triaged
out=$(node "$B/pass.mjs" --batch X-3 2>&1)
}
spawns_x2_batch(){
cat > "$T/desk/bin/setup-worktree.sh" <<EOF
mkdir -p "$T/wt/\$2"; echo "[setup-worktree] worktree=$T/wt/\$2"; echo "[setup-worktree] branch=\$3"
echo "[setup-worktree] database=widgets_x_8"; echo "[setup-worktree] migrate=failed"
EOF
q --batch X-2 init x2; q --batch X-2 add X-8; q --batch X-2 set X-8 state=triaged
out=$(node "$B/pass.mjs" --batch X-2 2>&1)
}
