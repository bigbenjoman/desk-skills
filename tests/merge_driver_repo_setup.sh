# shellcheck shell=bash
# Fixture state is consumed by the suites sourcing this file.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

# The repo's own batch paths, under a scratch desk home whose bin is this checkout's.
mkdir -p "$T/desk"; ln -s "$B" "$T/desk/bin"
unset DESK_AUTOPILOT_STATE DESK_QUEUE
export DESK_HOME="$T/desk"
SLUG=$(node --input-type=module -e "const E = await import('$B/desk-env.mjs'); console.log(E.repoSlug())")
SQ="$T/desk/repos/$SLUG/queue.json"; SS="$HOME/.desk-autopilot/$SLUG"
XQ="$T/desk/repos/$SLUG/batches/X-1/queue.json"; XS="$SS/batches/X-1"
YQ="$T/desk/repos/$SLUG/batches/Y-1/queue.json"; YS="$SS/batches/Y-1"
# bq <queue file> <batch> <ticket> <base, or - for none>: a handed-over batch of one running ticket.
bq(){ mkdir -p "$(dirname "$1")"; b=""; [ "$4" = - ] || b="\"base\":\"$4\","
  printf '{"version":1,"batch":"%s","supervised":true,%s"approved":{},"tickets":{"%s":{"key":"%s","state":"running","branch":"fix/%s"}}}\n' "$2" "$b" "$3" "$3" "$3" > "$1"; }
bq "$SQ" s1 T-1 -; bq "$XQ" X-1 T-2 feat/x; bq "$YQ" Y-1 T-3 feat/y

SHA1=1111111111111111111111111111111111111111; SHA2=2222222222222222222222222222222222222222
SHA3=3333333333333333333333333333333333333333
cat > "$T/prs.json" <<EOF
{
  "201": { "head": "fix/T-1", "base": "main",   "sha": "$SHA1", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "202": { "head": "fix/T-2", "base": "feat/x", "sha": "$SHA2", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "203": { "head": "fix/T-3", "base": "feat/y", "sha": "$SHA3", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] }
}
EOF
# feat/y's newest run of the required check failed; main and feat/x pass.
G=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; R=cccccccccccccccccccccccccccccccccccccccc
printf '{"tip":"%s","tips":{"feat/y":"%s"},"commits":{"%s":{"parent":null,"runs":[["test","completed","success"]]},"%s":{"parent":null,"runs":[["test","completed","failure","https://github.com/acme/widgets/actions/runs/870"]]}}}\n' \
  "$G" "$R" "$G" "$R" > "$T/base.json"

# The fake sleep: with sleep.pass holding n, the next n sleeps return at once; with sleep.real, it
# sleeps; otherwise it records the call and stops the driver, as merge_driver_setup.sh's does.
cat > "$T/stub/sleep" <<EOF
#!/usr/bin/env bash
echo "\$*" >> "\$FAKE_SLEEPS"
# What the repo's lock says as the driver waits: its pid, and its idle mark at each wait in idle.log.
cat "$SS/merge-driver/repo.lock.d/pid" > "$T/pid.seen" 2>/dev/null
{ cat "$SS/merge-driver/repo.lock.d/idle" 2>/dev/null || echo none; } >> "$T/idle.log"
# sleep.hook runs once, at the next wait; sleep.hook.<k> once, at the run's k-th wait.
if [ -f "$T/sleep.hook" ]; then bash "$T/sleep.hook"; rm -f "$T/sleep.hook"; fi
k=\$(wc -l < "\$FAKE_SLEEPS" | tr -d ' ')
if [ -f "$T/sleep.hook.\$k" ]; then bash "$T/sleep.hook.\$k"; rm -f "$T/sleep.hook.\$k"; fi
# With clock holding an epoch, each sleep moves it on by its seconds; with exits.every, each lands a worker's exit.
if [ -f "$T/clock" ]; then echo \$(( \$(cat "$T/clock") + \$1 )) > "$T/clock"; fi
if [ -f "$T/exits.every" ]; then mkdir -p "$SS/exits"; touch "$SS/exits/T-9.\$(wc -l < "\$FAKE_SLEEPS" | tr -d ' ').json"; fi
if [ -f "$T/sleep.real" ]; then exec /bin/sleep "\$@"; fi
n=\$(cat "$T/sleep.pass" 2>/dev/null || echo 0)
if [ "\$n" -gt 0 ]; then echo \$((n - 1)) > "$T/sleep.pass"; exit 0; fi
kill -TERM "\$PPID"
EOF
chmod +x "$T/stub/sleep"
sweep(){ : > "$T/gh.log"; rm -f "$T/sleeps"; out=$(MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --all-batches 2>&1); rc=$?; }
lists(){ grep -c "^pr list" "$T/gh.log"; }
# The repo's lock, then the standing batch's, X-1's and Y-1's: each lock's pid, or - with none.
RL="$SS/merge-driver/repo.lock.d"
locks(){ for d in "$RL" "$SS/merge-driver.lock.d" "$XS/merge-driver.lock.d" "$YS/merge-driver.lock.d"; do cat "$d/pid" 2>/dev/null || echo -; done | paste -sd' ' -; }

# Every base green, its newest run of the required check passed.
bases_green(){ printf '{"tip":"%s","commits":{"%s":{"parent":null,"runs":[["test","completed","success"]]}}}\n' "$G" "$G" > "$T/base.json"; }
# PR 204 into feat/x, its check pending, and its ticket T-4 in X-1's queue.
SHA4=4444444444444444444444444444444444444444
add204(){
  node -e 'const f = process.argv[1]; const p = JSON.parse(require("fs").readFileSync(f, "utf8")); p["204"] = { head: "fix/T-4", base: "feat/x", sha: process.argv[2], state: "open", draft: false, checks: [["test", "PENDING"]] }; require("fs").writeFileSync(f, JSON.stringify(p))' "$T/prs.json" "$SHA4"
  DESK_BATCH=X-1 node "$B/queue.mjs" add T-4 Task A >/dev/null 2>&1; DESK_BATCH=X-1 node "$B/queue.mjs" set T-4 branch=fix/T-4 state=running >/dev/null 2>&1
}
checks204(){ node -e 'const f = process.argv[1]; const p = JSON.parse(require("fs").readFileSync(f, "utf8")); p["204"].checks = [["test", process.argv[2]]]; require("fs").writeFileSync(f, JSON.stringify(p))' "$T/prs.json" "$1"; }
