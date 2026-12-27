#!/usr/bin/env bash
# suite: supervisor: the claims of runs that stopped
# layer: L2
# covers: desk/bin/supervisor.mjs desk/bin/run-claims.mjs desk/bin/usage-ledger.mjs
# A supervisor tick over one batch not handed over (supervisor_setup.sh), so it runs no pass and starts no
# driver: it settles the claims (run-claims.mjs) of runs that stopped all the same. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=supervisor_setup.sh
. "$(dirname "$0")/supervisor_setup.sh"
queue false '{}' "$RUNNING"; verdict "$NOTHING"
CL="$HOME/.desk-autopilot/machine/claims/claims.json"
out=$(tick); rc=$?
check "with no claims a tick says nothing of them and makes no store" '[ $rc -eq 0 ] && ! grep -q "claims:" "$LOG" && [ ! -e "$CL" ]'
mkdir -p "$(dirname "$CL")"
# claim <n> <state>: a claim acknowledged and expired on 20 December, by a process and a session that are gone.
claim(){ printf '{"id":"C-%s","epoch":%s,"repo":"acme/widgets","repo_dir":"%s","branch":"feat/T-%s","ticket":"T-%s","activity":"build","head":"%040d","session":"no-such-session-%s","worktree":"%s","runs":"%s/none","pool":"p","debit":{"week":1},"slots":{"process":1,"test":0},"state":"%s","owner":{"pid":2147483000,"start":"x"},"group":null,"acked_at":"2026-12-20T10:00:00Z","expires_at":"2026-12-20T10:01:00Z","why":null,"ended_at":"2026-12-20T10:01:00Z","outcome":"done","spend":null}' "$1" "$1" "$T/desk/repos/acme__widgets" "$1" "$1" 0 "$1" "$T/repo" "$T" "$2"; }
printf '{"v":1,"epoch":2,"claims":[%s,%s]}\n' "$(claim 1 running)" "$(claim 2 ended)" > "$CL"
out=$(tick); out=$(tick)
check "DS-1893 AC2: a tick holds the claim of a run that is gone, and says so once" 'grep -q "\"state\": \"held\"" "$CL" && [ "$(grep -c "claims: T-1 build (claim C-1:1) on feat/T-1 is held: its run stopped without giving a result" "$LOG")" = 1 ]'
check "DS-1893 AC1: and records an ended claim in the usage ledger, once" '[ "$(grep -rh "\"debit\":\"C-2:2\"" "$HOME" "$T/desk" 2>/dev/null | wc -l | tr -d " ")" = 1 ]'
printf '{' > "$CL"
out=$(tick); rc=$?
check "DS-1893 AC2: claims that cannot be read are said and left as they are" '[ $rc -eq 0 ] && grep -q "claims: none could be recovered" "$LOG" && [ "$(cat "$CL")" = "{" ]'
check "and no pass ran for any of it" '[ "$(count "$T/pass.calls")" = 0 ]'
echo "$PASS checks passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
