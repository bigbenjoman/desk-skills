#!/usr/bin/env bash
# suite: only desk's own pass or supervisor, run from the installed release, starts a Windows program (DS-1520)
# layer: L2
# DS-1497 kept suites from starting real Windows programs only through tests/run.sh's environment, so a
# suite run directly, or a worker's own call, still reached health.mjs startEngine and started Docker
# Desktop.exe, which brings its window forward when it already runs. The rule now lives where desk
# spawns (wsl-tools.mjs launchWindowsProgram). AC4's recurrence check: startEngine is called straight
# from a worktree's copy of desk and from this checkout, with none of run.sh's environment, on a fake
# WSL whose Docker Desktop.exe stub records being run; the suite fails if it ran. Then the rule itself
# (launchRefusal) against a staged installed release, and the machine log each try writes (AC3).
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"
T="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/test-launch-guard.XXXXXX")" && pwd -P)"
trap 'rm -rf "$T"' EXIT
PASS=0; FAIL=0; out=""
# Run directly on WSL (not through tests/run.sh) PATH still holds the real automount root's
# directories (/mnt/c/Windows/System32), which windowsPath prefers to the fake root: drop them, as
# run.sh does, so the stub tasklist.exe and Docker Desktop.exe are the only ones found (DS-1520).
real_root=$(node -e 'import(process.argv[1]).then((m) => console.log(m.automountRoot({})))' "$SRC/desk/bin/wsl-tools.mjs" 2>/dev/null); [ -n "$real_root" ] || real_root=/mnt/
kept_path=; old_ifs=$IFS; IFS=:; set -f
for d in $PATH; do case "${d%/}/" in "$real_root"[A-Za-z]/*) ;; *) kept_path="$kept_path${kept_path:+:}$d" ;; esac; done
set +f; IFS=$old_ifs; export PATH="$kept_path"
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }

# A fake WSL: wsl.conf moves the automount root to $T/win, which holds a Docker Desktop.exe stub that
# records each run and a tasklist.exe that lists no Docker Desktop; docker on PATH has no daemon.
mkdir -p "$T/home" "$T/stub" "$T/win/c/Program Files/Docker/Docker" "$T/win/c/Windows/System32"
printf '[automount]\nroot = %s/win\n' "$T" > "$T/wsl.conf"
DD="$T/win/c/Program Files/Docker/Docker/Docker Desktop.exe"
printf '#!/bin/sh\necho "ran $*" >> "%s/ran"\n' "$T" > "$DD"; chmod +x "$DD"
printf '#!/bin/sh\necho "INFO: No tasks are running which match the specified criteria."\n' > "$T/win/c/Windows/System32/tasklist.exe"
chmod +x "$T/win/c/Windows/System32/tasklist.exe"
printf '#!/bin/sh\necho "Cannot connect to the Docker daemon at unix:///var/run/docker.sock." >&2\nexit 1\n' > "$T/stub/docker"; chmod +x "$T/stub/docker"

# startEngine from the desk/bin at $1, with only a scratch HOME and DESK_HOME, the fake WSL and PATH:
# none of run.sh's DESK_WINDOWS_GUARD, DESK_WINDOWS_GUARD_ROOT or DESK_WSL=0.
engine(){
  out=$(cd "$T" && env -i HOME="$T/home" PATH="$T/stub:$PATH" DESK_HOME="$T/desk" DESK_WSL=1 DESK_WSL_CONF="$T/wsl.conf" \
    node --input-type=module -e 'const m = await import(process.argv[1]); console.log(JSON.stringify(await m.startEngine(process.env, 2000, 10, "no daemon")))' "$1/health.mjs" 2>&1)
}
logged(){ [ -f "$T/desk/windows-launches.jsonl" ] && wc -l < "$T/desk/windows-launches.jsonl" | tr -d ' ' || echo 0; }

# AC4: a worktree's copy of desk, as a worker runs it.
WT="$T/worktrees/DS-1520"; mkdir -p "$WT"; cp -R "$SRC/desk" "$WT/desk"
engine "$WT/desk/bin"
check "DS-1520 AC4 startEngine from a worktree, without run.sh's environment, does not run Docker Desktop.exe" '[ ! -e "$T/ran" ]'
check "DS-1520 AC1 it says why it did not start it" 'grep -qF "desk did not start Docker Desktop ($DD)" <<< "$out" && grep -qF "is not an installed release" <<< "$out"'
check "DS-1520 AC1 a refused start is not waited for: docker is not polled" '! grep -qF "check(s)" <<< "$out"'
check "DS-1520 AC3 the refusal is in the machine log, with the program, the caller and the reason" \
  'node -e "const l = JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\").trim().split(\"\n\").pop()); process.exit(l.program === process.argv[2] && l.caller === \"health.mjs startEngine\" && /docker did not answer/.test(l.reason) && l.started === false && /installed release/.test(l.why) ? 0 : 1)" "$T/desk/windows-launches.jsonl" "$DD"'
# AC4: this checkout, as a suite run directly (bash tests/test_x.sh) or a branch's code reaches it.
engine "$SRC/desk/bin"
check "DS-1520 AC4 startEngine from this checkout does not run Docker Desktop.exe either" '[ ! -e "$T/ran" ] && [ "$(logged)" = 2 ]'

# The rule (launchRefusal) against a staged install: <DESK_HOME>/releases/r1/bin, current -> releases/r1.
H="$T/inst"; mkdir -p "$H/releases/r1/bin" "$H/releases/r0/bin"
cp "$SRC/desk/bin/wsl-tools.mjs" "$SRC/desk/bin/usage-files.mjs" "$H/releases/r1/bin/"; : > "$H/releases/r1/bin/pass.mjs"; : > "$H/releases/r1/bin/supervisor.mjs"; : > "$H/releases/r1/bin/health.mjs"
cp "$SRC/desk/bin/wsl-tools.mjs" "$SRC/desk/bin/usage-files.mjs" "$H/releases/r0/bin/"; : > "$H/releases/r0/bin/pass.mjs"
ln -s releases/r1 "$H/current"
# refusal <wsl-tools.mjs to load> <script>: launchRefusal's answer, or "allowed".
refusal(){ out=$(env -i HOME="$T/home" PATH="$PATH" DESK_HOME="$H" node --input-type=module -e 'const m = await import(process.argv[1]); console.log(m.launchRefusal({ script: process.argv[2] }) ?? "allowed")' "$1" "$2" 2>&1); }
refusal "$H/releases/r1/bin/wsl-tools.mjs" "$H/releases/r1/bin/pass.mjs"
check "DS-1520 AC1 the installed release's pass may start a Windows program" '[ "$out" = allowed ]'
refusal "$H/releases/r1/bin/wsl-tools.mjs" "$H/releases/r1/bin/supervisor.mjs"
check "DS-1520 AC1 so may its supervisor" '[ "$out" = allowed ]'
out=$(env -i HOME="$T/home" PATH="$PATH" DESK_HOME="$H" DESK_AUTOPILOT_WORKER=1 node --input-type=module -e 'const m = await import(process.argv[1]); console.log(m.launchRefusal({ script: process.argv[2] }) ?? "allowed")' "$H/releases/r1/bin/wsl-tools.mjs" "$H/releases/r1/bin/pass.mjs" 2>&1)
check "DS-1520 AC1 a worker session running the installed pass may not" 'grep -qF "runs in an autopilot worker session" <<< "$out"'
refusal "$H/releases/r1/bin/wsl-tools.mjs" "$H/releases/r1/bin/health.mjs"
check "DS-1520 AC1 any other script of the installed release may not (health.mjs run by hand, a worker)" 'grep -qF "is not desk'"'"'s pass or supervisor" <<< "$out"'
refusal "$H/releases/r1/bin/wsl-tools.mjs" "$T/worktrees/DS-1520/desk/bin/pass.mjs"
check "DS-1520 AC1 nor a pass.mjs outside the release" 'grep -qF "is not desk'"'"'s pass or supervisor" <<< "$out"'
refusal "$H/releases/r0/bin/wsl-tools.mjs" "$H/releases/r0/bin/pass.mjs"
check "DS-1520 AC1 nor the pass of a release that is no longer current" 'grep -qF "is not the current release" <<< "$out"'
refusal "$SRC/desk/bin/wsl-tools.mjs" "$SRC/desk/bin/pass.mjs"
check "DS-1520 AC1 nor this checkout's pass, whatever DESK_HOME says" 'grep -qF "is not an installed release" <<< "$out"'

# AC3: an allowed start is logged with the program, its arguments, the caller and the reason.
out=$(env -i HOME="$T/home" PATH="$PATH" DESK_HOME="$H" node --input-type=module -e '
const m = await import(process.argv[1]);
const ran = [];
const r = m.launchWindowsProgram("/win/Docker Desktop.exe", ["-Autostart"], { caller: "probe", reason: "docker did not answer", script: process.argv[2], spawnFn: (f, a) => { ran.push([f, ...a].join(" ")); return { on() {}, unref() {} }; } });
console.log(JSON.stringify({ r, ran }));' "$H/releases/r1/bin/wsl-tools.mjs" "$H/releases/r1/bin/pass.mjs" 2>&1)
check "DS-1520 AC1 the allowed start runs the program" 'grep -qF "\"ran\":[\"/win/Docker Desktop.exe -Autostart\"]" <<< "$out" && grep -qF "\"started\":true" <<< "$out"'
check "DS-1520 AC3 and logs it" \
  'node -e "const l = JSON.parse(require(\"fs\").readFileSync(process.argv[1], \"utf8\").trim()); process.exit(l.program === \"/win/Docker Desktop.exe\" && l.args.join() === \"-Autostart\" && l.caller === \"probe\" && l.reason === \"docker did not answer\" && l.started === true && l.script === process.argv[2] && l.pid > 0 && l.at ? 0 : 1)" "$H/windows-launches.jsonl" "$H/releases/r1/bin/pass.mjs"'

echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
