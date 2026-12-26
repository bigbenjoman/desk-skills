#!/usr/bin/env bash
# suite: merge driver: the merge lease around the ledger check, the merge and its record (offline, fake gh)
# layer: L3
# budget: 340 DS-1418 (283 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
# The real merge-driver.sh, one loop at a time, set up by merge_driver_setup.sh, against a temporary
# lease directory, a fixture ticket ledger with its lever on and off, and the fake gh: the driver takes
# the merge lease for the repo and base (merge-lease.mjs) around one ledger check, merge and record.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

export DESK_LEASE_DIR="$T/leases" DESK_MACHINE="$T/machine.md"
SHA1=1111111111111111111111111111111111111111; SHA2=2222222222222222222222222222222222222222
LLOG="$DESK_LEASE_DIR/leases.log.jsonl"
# kinds <merge mode>: the machine profile's lease-kinds row.
kinds(){ printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `merge=%s` | test |\n' "$1" > "$DESK_MACHINE"; }
# fresh <merge mode>: one green PR, #501 for T-1 at SHA1, and nothing leased, logged or merged yet.
fresh(){
  kinds "$1"
  rm -rf "$DESK_LEASE_DIR" "$T/ledger" "$T/gh.hang"; mkdir -p "$DESK_LEASE_DIR"
  find "$SD" \( -name 'green-*' -o -name 'backoff-*' -o -name 'lease-unreadable' \) -delete 2>/dev/null
  : > "$T/merges.log"
  export DESK_MERGE_LOG="$T/merge-log-$RANDOM.jsonl"
  cat > "$T/prs.json" <<EOF
{ "501": { "head": "fix/T-1", "base": "main", "sha": "$SHA1", "state": "open", "draft": false, "checks": [["test", "SUCCESS"]] },
  "502": { "head": "fix/T-2", "base": "main", "sha": "$SHA2", "state": "open", "draft": true, "checks": [["test", "SUCCESS"]] } }
EOF
  q init lease
  q add T-1 Task A; q set T-1 branch=fix/T-1 state=done result.pr=501
  q add T-2 Task A; q set T-2 branch=fix/T-2 state=done result.pr=502
}
# record <type> <by>: the ledger records #501 merged (or armed) by another desk path at SHA1.
record(){
  node --input-type=module -e "const { append } = await import('$B/ticket-ledger.mjs');
    const data = '$1' === 'merged' ? { by: '$2', pr: 501, head_sha: '$SHA1', base: 'main' } : { by: '$2', pr: 501, head_sha: '$SHA1', line: 0 };
    append('$T', [{ type: '$1', batch: 'standing', key: 'T-1', data }]);"
}
# go [<levers>]: two loops, the first confirming #501 green and the second reaching its merge.
go(){
  local lv="${1-ledger}"
  out=""
  for _ in 1 2; do
    out="$out$(DESK_LEVERS="$lv" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-1 T-2" 2>&1)"$'\n'
  done
}
events(){ [ -f "$LLOG" ] && jq -r 'select(.kind == "merge") | .event' "$LLOG" | paste -sd' ' -; }
# hold: a session holds the merge lease on acme/widgets@main until the suite kills its process (HPID),
# never by the clock: a lifetime or TTL in seconds lapses before a slow runner's driver reaches it.
hold(){
  node -e "setTimeout(() => {}, 3600 * 1000)" & HPID=$!
  node "$B/leases.mjs" acquire merge acme/widgets@main --ttl 3600 --label "session hold-test" --pid "$HPID" >/dev/null
}
# holder: the holder's lease as the store has it, whether its process lives, and what the lease log says of it.
holder(){
  printf 'store: %s; pid %s %s; log: %s' \
    "$(jq -c '[.leases[] | select(.label == "session hold-test") | {key, owner, expires}]' "$DESK_LEASE_DIR/leases.json" 2>/dev/null || echo unreadable)" \
    "$HPID" "$(kill -0 "$HPID" 2>/dev/null && echo alive || echo exited)" \
    "$(jq -r 'select(.label == "session hold-test") | [.event, .why // empty] | join(" ")' "$LLOG" 2>/dev/null | paste -sd',' -)"
}

# ---- AC6: the kind off takes no lease and reads no ledger -------------------------------------------
fresh off; record merged "session other"; go
check "AC6 with the merge kind off, a green PR merges as before: no lease, no ledger check" '[ "$(merged)" = 501 ] && [ -z "$(events)" ] && ! echo "$out" | grep -q "ledger"'

# ---- AC5: on, ledger lever off ------------------------------------------------------------------------
fresh on; record merged "session other"; go ""
check "AC5 with the ledger lever off it merges under the lease, and says the ledger is off" '[ "$(merged)" = 501 ] && [ "$(events)" = "grant release" ] && echo "$out" | grep -q "#501 the ledger lever is off: no ledger check"'

# ---- AC2: on, ledger on, no record --------------------------------------------------------------------
fresh on; go
GRANT_AT=$(jq -r 'select(.kind == "merge" and .event == "grant") | .at' "$LLOG" 2>/dev/null)
FREE_AT=$(jq -r 'select(.kind == "merge" and .event == "release") | .at' "$LLOG" 2>/dev/null)
MERGED_AT=$(jq -r 'select(.type == "merged" and .key == "T-1") | .at' "$T/ledger/events.jsonl" 2>/dev/null)
check "AC2 the ledger read, the merge and the merged record all happen inside one hold, released after the record" '[ "$(merged)" = 501 ] && [ "$(events)" = "grant release" ] && [ -n "$MERGED_AT" ] && [[ "$GRANT_AT" < "$MERGED_AT" || "$GRANT_AT" == "$MERGED_AT" ]] && [[ "$MERGED_AT" < "$FREE_AT" || "$MERGED_AT" == "$FREE_AT" ]]'
check "AC2 the lease is the repo and base's, labelled with the driver and the PR" 'jq -r "select(.event == \"grant\") | .key + \" \" + .label" "$LLOG" | grep -q "^acme/widgets@main merge-driver .* #501$"'
check "AC2 the lease outlasts the merge bound and the records around it: a TTL of the bound plus 60" '[ "$(jq -r "select(.event == \"grant\") | .ttl" "$LLOG")" = 180 ]'

# ---- AC3: on, a record from another path at this head -------------------------------------------------
fresh on; record merged "session other"; go
check "AC3 a merge the ledger records at this head is not merged again, naming the path" '[ -z "$(merged)" ] && echo "$out" | grep -q "#501 NOT merged: the ticket ledger records it merged by session other at 111111111" && [ "$(events)" = "grant release" ]'
fresh on; record automerge_armed "stage-7 session"; go
check "AC3 an armed auto-merge the ledger records at this head is not merged, naming the path" '[ -z "$(merged)" ] && echo "$out" | grep -q "armed for auto-merge by stage-7 session"'
fresh on; record merged "session other"; jq '."501".sha = "'"$SHA2"'"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; go
check "AC3 a record at an older head does not stop a merge at the current one" '[ "$(merged)" = 501 ]'

# ---- AC4: shadow, the same record ---------------------------------------------------------------------
fresh shadow; record merged "session other"; go
check "AC4 in shadow it merges as before, and the lease log records a would-refuse naming the earlier path" '[ "$(merged)" = 501 ] && [ "$(jq -r "select(.event == \"would-refuse\") | .holders[0].label" "$LLOG")" = "session other" ]'

# ---- DS-1893: a run's claim on the PR's branch ----------------------------------------------------------
# claim <branch>: a held claim on <branch>, taken at an earlier commit and before its PR was known.
claim(){
  mkdir -p "$DESK_LEASE_DIR/claims"
  printf '{"v":1,"epoch":1,"claims":[{"id":"C-1","epoch":1,"repo":"acme/widgets","repo_dir":"%s","branch":"%s","ticket":"T-1","activity":"build","head":"%s","pr":null,"pool":"p","debit":{"week":1},"slots":{"process":1,"test":0},"state":"held","owner":{"pid":1,"start":"x"},"expires_at":"2026-12-20T10:01:00Z"}]}\n' "$T" "$1" "$SHA2" > "$DESK_LEASE_DIR/claims/claims.json"
}
fresh on; claim fix/T-1; go
check "DS-1893 AC3 the driver does not merge a PR whose branch a claim still holds, whatever has been pushed since" '[ -z "$(merged)" ] && echo "$out" | grep -q "#501 NOT merged: claim C-1:1 (T-1 build, held) still holds fix/T-1" && [ "$(events)" = "grant release" ]'
fresh on; claim fix/T-9; go
check "DS-1893 and a claim on another branch stops nothing" '[ "$(merged)" = 501 ]'

# ---- AC1: a session holds the lease -------------------------------------------------------------------
one(){ out=$(DESK_LEVERS=ledger MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-1 T-2" 2>&1); }
fresh on; one; hold
# The driver runs in the background; the holder lets go only once the driver says it is waiting (or the
# driver has exited, or two minutes pass), so how long either takes to start cannot decide the check.
DOUT="$T/ac1.out"
DESK_LEVERS=ledger MERGE_DRIVER_LEASE_WAIT_SECS=300 MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-1 T-2" > "$DOUT" 2>&1 & DPID=$!
for _ in $(seq 600); do grep -q "waiting for the merge lease" "$DOUT" && break; kill -0 "$DPID" 2>/dev/null || break; command -p sleep 0.2; done
HELD="$(holder)"
kill "$HPID" 2>/dev/null; wait "$HPID" 2>/dev/null
wait "$DPID"; out=$(cat "$DOUT")
f=$FAIL
check "AC1 with a session holding the lease, the driver waits, says who holds it, then merges" '[ "$(merged)" = 501 ] && echo "$out" | grep -q "#501 waiting for the merge lease on acme/widgets@main: merges into acme/widgets@main is held by session hold-test (pid $HPID"'
[ "$FAIL" = "$f" ] || echo "     the holder's lease when the driver waited or finished: $HELD"

# ---- AC9: another base takes another lease ------------------------------------------------------------
fresh on; hold
sed_cfg="$T/config-next.md"; while IFS= read -r l; do case "$l" in '| Default branch |'*) echo '| Default branch | `next` |' ;; *) echo "$l" ;; esac; done < "$T/config.md" > "$sed_cfg"
jq '."501".base = "next"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
out=$(DESK_CONFIG="$sed_cfg" MERGE_DRIVER_LEASE_WAIT_SECS=0 bash -c 'for i in 1 2; do DESK_LEVERS=ledger MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$1" --tickets "T-1 T-2" 2>&1; done' _ "$B/merge-driver.sh")
check "AC9 a driver on another base does not wait on main's merge lease" '[ "$(merged)" = 501 ] && ! echo "$out" | grep -q "waiting for the merge lease" && jq -e "select(.event == \"grant\" and .key == \"acme/widgets@next\")" "$LLOG" >/dev/null'
kill "$HPID" 2>/dev/null; wait "$HPID" 2>/dev/null

# ---- AC7 and AC8: an unreadable store -----------------------------------------------------------------
fresh on; echo 'not json' > "$DESK_LEASE_DIR/leases.json"; go
check "AC7 with the kind on and the store unreadable, it does not merge and names the reset command" '[ -z "$(merged)" ] && echo "$out" | grep -q "#501 merges wait for the lease store: .*desk-env lease reset --reason"'
fresh shadow; echo 'not json' > "$DESK_LEASE_DIR/leases.json"; go
first="$out"
jq '."501".state = "merged" | ."502".draft = false' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; go
check "AC8 in shadow with the store unreadable it merges as before, and says leases were unreadable once" '[ "$(merged)" = "501 502" ] && [ "$(echo "$first" | grep -c "leases were unreadable")" -eq 1 ] && ! echo "$out" | grep -q "leases were unreadable"'

# ---- AC10: a merge call that does not return ----------------------------------------------------------
fresh on; touch "$T/gh.hang"
out=""; for _ in 1 2; do out="$out$(DESK_LEVERS=ledger MERGE_DRIVER_MERGE_SECS=1 MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-1 T-2" 2>&1)"$'\n'; done
check "AC10 a merge call past its bound releases the lease and logs the PR as unconfirmed" '[ -z "$(merged)" ] && [ "$(events)" = "grant release" ] && echo "$out" | grep -q "#501 merge UNCONFIRMED: gh pr merge did not return in 1s" && qf T-1 .merge_blocked | grep -q "^merge unconfirmed:"'
check "an unconfirmed merge's note reads as desk's to confirm" 'note_is confirm T-1'
check "AC10 the lease TTL follows the merge bound it covers" '[ "$(jq -r "select(.event == \"grant\") | .ttl" "$LLOG")" = 61 ]'
fresh shadow; echo 3 > "$T/gh.hang"
out=""; for _ in 1 2; do out="$out$(DESK_LEVERS=ledger MERGE_DRIVER_MERGE_SECS=1 MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-1 T-2" 2>&1)"$'\n'; done
check "AC4 in shadow the merge call is not bounded: a slow one merges as before" '[ "$(merged)" = 501 ] && ! echo "$out" | grep -q "UNCONFIRMED"'
rm -f "$T/gh.hang"

# ---- DS-1088: a merge into a batch base takes the base's preview-build unit first ---------------------
# pfresh <preview mode> [<base>]: the merge kind off and preview-build at <mode>, Vercel team acme, and
# #501 merging into the batch's base feat/x (or <base>, which may be main). pheld: another PR's build
# holds acme's one unit. punits: the preview-build units the store holds, as "<label> <ttl>".
cp "$T/config.md" "$T/config-vercel.md"; echo '| Vercel | `acme` |' >> "$T/config-vercel.md"
pfresh(){
  fresh off
  printf '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `merge=off,preview-build=%s` | test |\n' "$1" > "$DESK_MACHINE"
  jq --arg b "${2:-feat/x}" '.base = $b' "$DESK_QUEUE" > "$T/q.tmp" && mv "$T/q.tmp" "$DESK_QUEUE"
  jq --arg b "${2:-feat/x}" '."501".base = $b' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
}
pheld(){ node "$B/leases.mjs" acquire preview-build acme --ttl 1200 --no-owner --label "acme/site#7" >/dev/null 2>&1; }
punits(){ node "$B/leases.mjs" list --json 2>/dev/null | jq -r 'select(.kind == "preview-build") | "\(.label) \(.ttl)"' | paste -sd',' -; }
pgrant(){ jq -r 'select(.kind == "preview-build" and .event == "grant" and .label == "acme/widgets@feat/x") | .at' "$LLOG" 2>/dev/null | head -1; }
export DESK_CONFIG="$T/config-vercel.md"
pfresh on; pheld; go
check "DS-1088 AC1 with the preview-build slot held, a green PR into the batch base is not merged this loop" '[ -z "$(merged)" ] && [ -e "$SD/green-501" ] && [ "$(punits)" = "acme/site#7 1200" ]'
check "DS-1088 AC1 and the log says the merge waits for the preview-build slot" 'echo "$out" | grep -qF "#501 the merge into feat/x waits for the preview-build slot (acme: the preview-build slot for acme is held by acme/site#7" && echo "$out" | grep -qF "not merging it this loop"'
rm -rf "$DESK_LEASE_DIR"; mkdir -p "$DESK_LEASE_DIR"; go
MERGED_AT=$(jq -r 'select(.event == "merged" and .pr == "501") | .at' "$DESK_MERGE_LOG" 2>/dev/null)
check "DS-1088 AC2 with the slot free it merges, and the lease log shows the base's preview-build grant before the merge" '[ "$(merged)" = 501 ] && [ -n "$(pgrant)" ] && [ -n "$MERGED_AT" ] && [[ "$(pgrant)" < "$MERGED_AT" || "$(pgrant)" == "$MERGED_AT" ]]'
check "DS-1088 AC2 the unit is kept for the base's build, lapsing at its TTL" '[ "$(punits)" = "acme/widgets@feat/x 1200" ]'
for mode in off shadow; do
  pfresh "$mode"; pheld; : > "$T/gh.log"; go
  check "DS-1088 AC4 preview-build $mode: a PR into the batch base merges as before, the slot held or not" '[ "$(merged)" = 501 ] && ! echo "$out" | grep -q "waits for the preview-build slot"'
  if [ "$mode" = off ]; then check "DS-1088 AC4 preview-build off: no unit is taken, so the base's open PR is not looked up" '! grep -q "^pr list .*--head" "$T/gh.log"'; fi
done
pfresh on; export DESK_CONFIG="$T/config.md"; : > "$T/gh.log"; go
check "DS-1088 with no §4 Vercel team, a merge into the batch base makes no preview-build GitHub read" '[ "$(merged)" = 501 ] && ! grep -q "^pr list .*--head" "$T/gh.log"'
export DESK_CONFIG="$T/config-vercel.md"
pfresh on main; pheld; go
check "DS-1088 a merge into the default branch takes no preview-build unit: its build is production" '[ "$(merged)" = 501 ] && [ "$(punits)" = "acme/site#7 1200" ] && ! echo "$out" | grep -q "preview-build"'
# With the base's promotion PR open on GitHub, its builds hold one unit labelled by that PR, as the base
# sync's push does: a merge joins it rather than waiting on it, and joins a unit the base took before the
# PR opened (`@feat/x`) too, putting the PR's number on it. ppromo: #300, feat/x into main, open.
ppromo(){ jq '."300" = { head: "feat/x", base: "main", sha: "'"$SHA2"'", state: "open", draft: true, checks: [] }' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; }
for held in "acme/widgets#300" "acme/widgets@feat/x"; do
  pfresh on; ppromo; node "$B/leases.mjs" acquire preview-build acme --ttl 600 --no-owner --label "$held" >/dev/null 2>&1; go
  check "DS-1088 with the promotion PR open and the base's unit held as $held, the merge joins it and keeps it for the build under the PR's label" '[ "$(merged)" = 501 ] && [ "$(punits)" = "acme/widgets#300 1200" ] && ! echo "$out" | grep -q "waits for the preview-build slot"'
done
pfresh on; ppromo; go
check "DS-1088 with the promotion PR open and the slot free, the merge's grant is labelled by that PR, as the base sync's is" '[ "$(merged)" = 501 ] && jq -e "select(.kind == \"preview-build\" and .event == \"grant\" and .label == \"acme/widgets#300\")" "$LLOG" >/dev/null'
# A merge that is refused started no build, so the unit of the base's build in flight keeps its expiry.
pfresh on; jq '."501".refuse = true' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
node "$B/leases.mjs" acquire preview-build acme --ttl 600 --no-owner --label "acme/widgets@feat/x" >/dev/null 2>&1
was=$(node "$B/leases.mjs" list --json 2>/dev/null | jq -r 'select(.kind == "preview-build") | .expires'); go
check "DS-1088 a refused merge into the base leaves the unit of its build in flight as it was, not renewed" '[ -z "$(merged)" ] && echo "$out" | grep -q "#501 merge refused" && [ "$(punits)" = "acme/widgets@feat/x 600" ] && [ "$(node "$B/leases.mjs" list --json 2>/dev/null | jq -r "select(.kind == \"preview-build\") | .expires")" = "$was" ]'
pfresh on; echo 'not json' > "$DESK_LEASE_DIR/leases.json"; go
check "DS-1088 a lease store it cannot read is logged, and the merge goes ahead without a unit" '[ "$(merged)" = 501 ] && echo "$out" | grep -qF "#501 could not take a preview-build lease for feat/x (preview-slot.mjs exit 4) — merging without it"'
export DESK_CONFIG="$T/config.md"

finish lease
