#!/usr/bin/env bash
# suite: merge driver: PR reads from the GitHub mirror (offline, fake gh, stub mirror)
# layer: L3
# budget: 305 DS-1858 (253 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
# The real merge-driver.sh and gate.mjs, one loop at a time, set up by merge_driver_setup.sh, with the
# machine profile's github-mirror-reads row on and a stub mirror store built from the fake gh's PRs (a
# daemon record naming this shell, so it reads as running). With reads on, the driver lists its open PRs
# and reads their review threads from the mirror, gates on the mirror's copy, reuses a verdict while a
# PR's fingerprint is unchanged (a PR waiting on a person for up to 30 minutes), and merges only after one
# live read of the head. A copy over 2 minutes old is unread; a mirror with no heartbeat for 10 minutes
# is read around, live, each call marked; with the row off every read is live as before. A wrapper in
# front of the fake gh logs each call with the DESK_GH_MIRROR it ran under, in gh-env.log.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=merge_driver_setup.sh
. "$S/merge_driver_setup.sh"

write_rv_config
prod_config(){ cp "$T/config-rv.md" "$T/config-prod-$1.md"; echo "| Main deploys production | \`$1\` |" >> "$T/config-prod-$1.md"; }
prod_config no; prod_config yes
reads(){ printf '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `github-mirror-reads` | `%s` | test |\n' "$1" > "$T/machine.md"; }
reads on
mkdir -p "$T/envstub"
printf '#!/bin/sh\necho "${DESK_GH_MIRROR:-live} $*" >> "%s/gh-env.log"\nexec "%s/stub/gh" "$@"\n' "$T" "$T" > "$T/envstub/gh"; chmod +x "$T/envstub/gh"
export PATH="$T/envstub:$PATH" DESK_MACHINE="$T/machine.md" DESK_MIRROR_DIR="$T/mirror" DESK_MIRROR_SHADOW_DIR="$T/shadow"

# mirror_sync [<copies' age, s>] [<heartbeat's age, s>]: the mirror's store as a running daemon (this
# shell) would hold prs.json: each open PR with its checks, and its review payload's reviews (and a PR's
# "mirrorReviews", a review only the mirror has seen yet) and threads. Every PR is fetched afresh, so each
# request a write left (the driver's touch, DS-1266) is served, and dropped as the daemon drops it.
mirror_sync(){
  rm -rf "$T/mirror/requests"
  node --input-type=module - "$B" "$T/prs.json" "$T/mirror" "${1:-5}" "${2:-5}" "$$" <<'NODE'
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [bin, file, root, age, beat, pid] = process.argv.slice(2);
const S = await import(pathToFileURL(join(bin, 'mirror', 'store.mjs')).href);
const { prOf } = await import(pathToFileURL(join(bin, 'mirror', 'mirror.mjs')).href);
const now = Date.now(), iso = (ms) => new Date(ms).toISOString(), at = iso(now - Number(age) * 1000);
const stored = {};
for (const [n, p] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) {
  if (p.state !== 'open') continue;
  const pl = p.payload && existsSync(p.payload) ? JSON.parse(readFileSync(p.payload, 'utf8')).data.repository.pullRequest : { reviews: { nodes: [] }, reviewThreads: { nodes: [] } };
  const threads = (pl.reviewThreads?.nodes ?? []).map((t) => ({ ...t, id: `${n}-${t.id}` }));
  const [dec] = String(p.feedback ?? '').split(' ');
  const value = prOf({ number: Number(n), title: p.title ?? 't', body: p.body ?? '', createdAt: '2026-11-29T10:00:00Z', state: 'OPEN', isDraft: !!p.draft,
    author: { login: p.author ?? 'tester' }, headRefName: p.head, headRefOid: p.sha, baseRefName: p.base, baseRefOid: 'b'.repeat(40), mergeCommit: null,
    mergeStateStatus: p.mergeState ?? 'CLEAN', mergeable: 'MERGEABLE', reviewDecision: dec && dec !== 'NONE' ? dec : null,
    autoMergeRequest: p.autoMerge ? { enabledAt: '2026-01-01T00:00:00Z' } : null,
    reviews: { nodes: [...(pl.reviews?.nodes ?? []), ...(p.mirrorReviews ?? [])] },
    reviewThreads: { totalCount: threads.length, pageInfo: { hasNextPage: false }, nodes: threads },
    commits: { nodes: [{ commit: { oid: p.sha, committedDate: iso(now - 3600000), statusCheckRollup: { state: 'SUCCESS', contexts: { totalCount: (p.checks ?? []).length, pageInfo: { hasNextPage: false },
      nodes: (p.checks ?? []).map(([name, c, run, job, startedAt]) => ({ __typename: 'CheckRun', name, status: c === 'QUEUED' ? 'QUEUED' : 'COMPLETED', conclusion: c === 'QUEUED' ? null : c,
        startedAt: startedAt ?? null, completedAt: null, detailsUrl: run ? `https://github.com/acme/widgets/actions/runs/${run}/job/${job ?? run}` : null,
        checkSuite: { workflowRun: { workflow: { name: 'ci' } } } })) } } } }] } });
  stored[n] = { value, fetched_at: at, source: 'snapshot', fingerprint: S.fingerprint(value) };
}
S.writeMirror({ pid: Number(pid), started_at: iso(now - 3600000), cycle_at: iso(now - Number(beat) * 1000), on: true, commit: 'x' }, root);
S.writeRepo('acme__widgets', { repo: 'acme/widgets', snapshot_at: at, synced_at: at }, root);
S.writePrs('acme__widgets', { at, prs: stored }, root);
NODE
}

# tl_prs <name> "<n>|<sha>|<check conclusion>"...: a batch with one ticket of its own (T-1, whose PR is
# merged) and these open, fenced, ready PRs into main, each recorded as a desk PR no ticket owns, each with
# a clean desk-review at its head; the mirror then holds them, fetched just now.
tl_prs(){
  : > "$T/merges.log"; : > "$T/gh.log"; : > "$T/gh-env.log"; rm -rf "$SD" "$T/mirror"; echo '{}' > "$T/prs.json"
  q init "mr-$1"; shift
  q add T-1 Story A; q set T-1 branch=feat/T-1 state=done result.pr=1
  local row n sha concl rec="[]"
  for row in "$@"; do
    IFS='|' read -r n sha concl <<EOF_ROW
$row
EOF_ROW
    vp "$n" "$sha" "$CLEAN"
    jq --arg n "$n" --arg sha "$sha" --arg c "$concl" --arg pl "$T/vp-$n.json" \
      '.[$n] = { head: "fix/stray-\($n)", base: "main", sha: $sha, state: "open", draft: false, title: "fix: stray \($n)", payload: $pl, checks: [["test", $c]] }' \
      "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
    rec=$(jq -c --argjson n "$n" '. + [{ pr: $n, title: "fix: stray \($n)", branch: "fix/stray-\($n)", since: "2026-11-29T10:00:00Z" }]' <<<"$rec")
  done
  node "$B/queue.mjs" set-batch "ticketless_prs=$rec" >/dev/null 2>&1
  RV_TICKETS="T-1"
  mirror_sync
}
mark(){ wc -l < "$T/gh.log" | tr -d ' '; }
# after <line>: the gh calls since that line of gh.log.
after(){ tail -n +"$(( $1 + 1 ))" "$T/gh.log"; }
gated(){ grep -c "^run list .*--commit $1" "$T/gh.log"; }

SHA301=e301111111111111111111111111111111111111; SHA302=e302222222222222222222222222222222222222
SHA303=e303333333333333333333333333333333333333; SHA304=e304444444444444444444444444444444444444
SHA305=e305555555555555555555555555555555555555; MOVED=f302222222222222222222222222222222222222
SHA306=e306666666666666666666666666666666666666; SHA307=e307777777777777777777777777777777777777
# The fields of the merge's one confirming read (gh-confirm.mjs, merge-log.mjs ghMerged with `more`).
CONFIRM_FIELDS=state,headRefOid,mergedBy,isDraft,reviewDecision,statusCheckRollup,baseRefName

# ---- AC7, AC2, AC4: a green PR is listed, gated and reviewed from the mirror, and merged after one live read ----
tl_prs ac7 "301|$SHA301|SUCCESS"
RV_CONFIG="$T/config-prod-no.md"; rvloop; rvloop
check "DS-1248 AC7: the driver sends no open-PR list" '! grep -q "^pr list" "$T/gh.log"'
check "DS-1248 AC7: and no review threads query" '! grep -q "^api graphql" "$T/gh.log"'
# The one other view is the merge log's, after the merge, naming who merged it (merge-log.mjs ghMergedBy).
check "DS-1248 AC2: the gate reads the PR from the mirror, sending no PR view but the merge's confirming read" \
  '[ "$(grep "^pr view 301 " "$T/gh.log" | grep -v -- "--json $CONFIRM_FIELDS$" | grep -vc -- "--json state,headRefOid,mergedBy$")" = 0 ] && [ "$(gated "$SHA301")" -ge 1 ]'
check "DS-1248 AC4: the merge follows one live read of the PR, pinned to the head it gave" \
  '[ "$(grep -c "^pr view 301 --repo acme/widgets --json $CONFIRM_FIELDS$" "$T/gh.log")" = 1 ] && grep -qx "301 main $SHA301" "$T/merges.log" && echo "$out" | grep -q "#301 MERGED"'
check "DS-1266 AC3: the merge is told to the mirror, which is asked to fetch the PR again" '[ -f "$T/mirror/requests/acme__widgets@301.json" ]'

# ---- AC4: a head that moved on GitHub since the mirror's copy is not merged on the copy's verdict -------------
tl_prs ac4 "302|$SHA302|SUCCESS"
rvloop
jq --arg s "$MOVED" '.["302"].sha = $s' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rvloop
check "DS-1248 AC4: GitHub's head moved after the mirror's copy: not merged, and gated again next loop" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#302 is open at $MOVED on GitHub, not e30222222, the head its gate read — not merging; gated again next loop"'

# ---- AC4: the live read shows a draft since the mirror's copy: not merged, and the claim is closed -----------
tl_prs ac4d "306|$SHA306|SUCCESS"
rvloop
jq '.["306"].draft = true' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rvloop
check "DS-1248 AC4: a PR the live read shows a draft, at the gate's head, is not merged on the copy's verdict" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#306 at e30666666: GitHub'\''s live read says it is a draft since the copy its gate read — not merging; gated again next loop" && ! echo "$out" | grep -q "claim was not closed"'

# ---- DS-2111 AC7: a required check queued again since the mirror's copy: not merged that loop, naming it --------
SHA334=e334444444444444444444444444444444444444
tl_prs ac7r "334|$SHA334|SUCCESS"
rvloop
jq '.["334"].checks = [["test", "QUEUED"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rvloop
check "DS-2111 AC7: a required check passed in the mirror's copy and queued again on GitHub: not merged, and the log names it" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#334 at e33444444: GitHub'\''s live read says test is queued or running again since the copy its gate read — not merging; gated again next loop"'
jq '.["334"].checks = [["test", "SUCCESS"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
rvloop; rvloop
check "DS-2111 AC7: passed again, it merges" 'grep -qx "334 main $SHA334" "$T/merges.log"'

# ---- AC4: with reads on, a live read that fails before the merge holds it: the copy alone is never merged on --
tl_prs ac4u "307|$SHA307|SUCCESS"
rvloop
touch "$T/gh.confirmfail"; rvloop; rm -f "$T/gh.confirmfail"
check "DS-1248 AC4: the confirming read failing, a verdict on the mirror's copy is not merged" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#307 could not be read live before its merge (.*), and its verdict rests on the GitHub mirror'\''s copy — not merging it this loop"'
rvloop
check "DS-1248 AC4: and once GitHub answers, it merges, its earlier claim closed" 'grep -qx "307 main $SHA307" "$T/merges.log"'

# ---- AC5: a copy over 2 minutes old is unread, and nothing is read live --------------------------------------
tl_prs ac5 "303|$SHA303|SUCCESS"
mirror_sync 180
rvloop
check "DS-1248 AC5: the mirror's open PRs confirmed 3 minutes ago are unread this loop, with no list sent" \
  'echo "$out" | grep -q "the open PRs are unread this loop: unread: the mirror last confirmed its open PRs at .*, over 120s ago" && ! grep -q "^pr list" "$T/gh.log" && [ -z "$(merged)" ]'

# ---- AC8: a mirror with no heartbeat for 10 minutes is read around, live, each read marked degraded -----------
tl_prs ac8 "303|$SHA303|SUCCESS"
mirror_sync 5 660
rvloop; rvloop
check "DS-1248 AC8: the list, the PR and its threads are read live, each call marked mirror-degraded" \
  'grep -q "^degraded pr list " "$T/gh-env.log" && grep -q "^degraded pr view 303 .*statusCheckRollup" "$T/gh-env.log" && grep -q "^degraded api graphql" "$T/gh-env.log" && grep -qx "303 main $SHA303" "$T/merges.log"'

# ---- AC9: with the row off, every read is live as before --------------------------------------------------------
reads off
tl_prs ac9 "303|$SHA303|SUCCESS"
rvloop; rvloop
check "DS-1248 AC9: reads off: the list, the PR and its threads are read live and unmarked, and it merges" \
  'grep -q "^live pr list " "$T/gh-env.log" && grep "^live pr view 303 " "$T/gh-env.log" | grep -v -- "--json $CONFIRM_FIELDS$" | grep -q statusCheckRollup && grep -q "^live api graphql" "$T/gh-env.log" && ! grep -q "^degraded" "$T/gh-env.log" && grep -qx "303 main $SHA303" "$T/merges.log"'
reads on

# ---- AC1, AC2: an unchanged fingerprint reuses the verdict with no read for the PR; a changed one gates afresh --
tl_prs ac1 "304|$SHA304|FAILURE"
rvloop
m=$(mark); rvloop
check "DS-1248 AC1: a PR whose fingerprint is unchanged reuses its verdict" 'echo "$out" | grep -q "#304 verdict reused at e30444444"'
check "DS-1248 AC1: and sends no GitHub read for that PR" '[ -z "$(after "$m" | grep -E "(^| )304( |$)|$SHA304")" ]'
# A second review the mirror has seen, at the same head and checks: the fingerprint changes.
jq '.["304"].mirrorReviews = [{ id: "PRR_9", author: { login: "someone" }, body: "a look", state: "COMMENTED", submittedAt: "2026-12-06T10:00:00Z", commit: { oid: .["304"].sha } }]' \
  "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; mirror_sync
rvloop
check "DS-1248 AC2: a new review changes the fingerprint, and the PR is gated afresh from the mirror" \
  '! echo "$out" | grep -q "#304 verdict reused" && [ "$(gated "$SHA304")" = 2 ] && ! grep -q "^pr view 304 .*statusCheckRollup" "$T/gh.log"'

# ---- AC3: a green PR held only for a person is re-gated at most every 30 minutes, and read afresh to merge -----
tl_prs ac3 "305|$SHA305|SUCCESS"
RV_CONFIG="$T/config-prod-yes.md"; rvloop; rvloop
check "DS-1248 AC3: green and confirmed, it is held for a person: merging it into main deploys production" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#305 green and clean-reviewed at e30555555, HELD: merging it into main deploys production"'
n0=$(gated "$SHA305"); rvloop; rvloop
check "DS-1248 AC3: while it waits on the person, its verdict is reused, with no gate reads" \
  '[ "$(gated "$SHA305")" = "$n0" ] && [ "$(echo "$out" | grep -c "#305 verdict reused at e30555555")" = 1 ] && echo "$out" | grep -q "HELD: merging it into main deploys production"'
jq '.at -= 1801' "$SD/verdict-305.json" > "$SD/v.tmp" && mv "$SD/v.tmp" "$SD/verdict-305.json"
rvloop
check "DS-1248 AC3: a verdict 30 minutes old is read afresh" '[ "$(gated "$SHA305")" = $((n0 + 1)) ] && ! echo "$out" | grep -q "#305 verdict reused"'
# The hold lifts with the config, which a kept verdict is keyed on (merge-driver.sh config_tag), so the
# verdict is not reused: it is gated afresh before it merges. A hold lifting with nothing else changed
# (the person's answer) reads afresh the loop after: test_merge_driver_dependabot.sh DS-1155 AC4.
RV_CONFIG="$T/config-prod-no.md"; rvloop
check "DS-1248 AC3: once nothing waits on the person, a reused verdict is not merged on: it is gated afresh, then merged" \
  '! echo "$out" | grep -q "#305 verdict reused" && [ "$(gated "$SHA305")" = $((n0 + 2)) ] && grep -qx "305 main $SHA305" "$T/merges.log"'

# ---- AC1, AC3: a PR once green at its head, then stopped before its green is weighed, reuses its verdict too ----
# Each was green a loop ago, then: #321 BEHIND (§3 pr-update-branch not yes), #322 changes requested,
# #323 DIRTY, #324 red, #325 under a §4 Merge hold that starts to apply at that head.
SHA321=e321111111111111111111111111111111111111; SHA322=e322222222222222222222222222222222222222
SHA323=e323333333333333333333333333333333333333; SHA324=e324444444444444444444444444444444444444
SHA325=e325555555555555555555555555555555555555
sed 's/| Merge holds | `none` |/| Merge holds | `infra\/**: deploys the stack` |/' "$T/config-prod-no.md" > "$T/config-hold.md"
tl_prs once "321|$SHA321|SUCCESS" "322|$SHA322|SUCCESS" "323|$SHA323|SUCCESS" "324|$SHA324|SUCCESS" "325|$SHA325|SUCCESS"
jq '.["325"].files = ["infra/main.tf"]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
RV_CONFIG="$T/config-prod-no.md"; rvloop
check "DS-1248 AC3: setup — all five are green at their heads, confirming" \
  '[ -z "$(merged)" ] && [ "$(cat "$SD"/green-32[1-5] | wc -l | tr -d " ")" = 5 ]'
jq '.["321"].mergeState = "BEHIND" | .["322"].feedback = "CHANGES_REQUESTED 0" | .["323"].mergeState = "DIRTY" | .["324"].checks = [["test", "FAILURE"]]' \
  "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; mirror_sync
RV_CONFIG="$T/config-hold.md"; rvloop
held5(){ echo "$out" | grep -q "#321 BEHIND and §3 pr-update-branch is" && echo "$out" | grep -q "#322 has outstanding review feedback (CHANGES_REQUESTED" \
  && echo "$out" | grep -q "#323 DIRTY" && echo "$out" | grep -q "#324 red at e32444444" && echo "$out" | grep -q "#325 HELD by §4 Merge holds"; }
gates5(){ for s in "$SHA321" "$SHA322" "$SHA323" "$SHA324" "$SHA325"; do gated "$s"; done | paste -sd' ' -; }
check "DS-1248 AC2: each one's change is gated afresh, and it is held for it" '[ -z "$(merged)" ] && ! echo "$out" | grep -q "verdict reused" && held5'
n5=$(gates5); m=$(mark); rvloop; one=$out; rvloop
check "DS-1248 AC3: while each is unchanged, two more loops hold it on its kept verdict, with no gate reads" \
  '[ "$(gates5)" = "$n5" ] && held5 && [ "$(echo "$one" | grep -c "#32[1-5] verdict reused at")" = 5 ] && [ "$(echo "$out" | grep -c "#32[1-5] verdict reused at")" = 5 ]'
check "DS-1248 AC1: and send no GitHub read for any of them" '[ -z "$(after "$m" | grep -E "(^| )32[1-5]( |$)|e32[1-5]")" ]'
jq '.["321"].mergeState = "CLEAN"' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; mirror_sync; rvloop
check "DS-1248 AC3: one up to date again is gated afresh, and merged on that read" \
  '! echo "$out" | grep -q "#321 verdict reused" && [ "$(merged)" = 321 ] && [ "$(gated "$SHA321")" = $(( ${n5%% *} + 1 )) ]'

# ---- AC1: a green PR held behind a repaired PR, and that repaired PR, reuse their verdicts while unchanged ----
SHAP=e309999999999999999999999999999999999999; SHAR=e310000000000000000000000000000000000000; HEADR=f310000000000000000000000000000000000000
: > "$T/merges.log"; : > "$T/gh.log"; rm -rf "$SD" "$T/mirror"; q init mr-repair
q add T-401 Task A; q set T-401 branch=fix/T-401 state=done result.pr=411
q add T-402 Task A; q set T-402 branch=fix/T-402 state=done result.pr=412
NOW=$(node -p 'new Date().toISOString()')
q set T-402 "fix_tries=[{\"try\":1,\"head\":\"$HEADR\",\"kind\":\"conflict\",\"at\":\"$NOW\",\"finished\":\"$NOW\"}]"
vp 411 "$SHAP" "$CLEAN"; vp 412 "$SHAR" "$CLEAN"
jq -n --arg p "$SHAP" --arg r "$SHAR" --arg pp "$T/vp-411.json" --arg pr "$T/vp-412.json" '{
  "411": { head: "fix/T-401", base: "main", sha: $p, state: "open", draft: false, title: "T-401: a", payload: $pp, checks: [["test", "SUCCESS"]], files: ["src/shared.txt"] },
  "412": { head: "fix/T-402", base: "main", sha: $r, state: "open", draft: true, title: "T-402: a", payload: $pr, checks: [["test", "SUCCESS"]], files: ["src/shared.txt"] } }' > "$T/prs.json"
RV_TICKETS="T-401 T-402"; mirror_sync
rvloop; rvloop
check "DS-1248 AC1: green and confirmed, #411 is held behind repaired #412" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "#411 HELD: it changes src/shared.txt, as repaired #412 (T-402) does"'
p0=$(gated "$SHAP"); r0=$(gated "$SHAR"); m=$(mark); rvloop; rvloop
check "DS-1248 AC1: while both are unchanged, the held PR and the repaired one reuse their verdicts, with no gate reads" \
  '[ "$(gated "$SHAP")" = "$p0" ] && [ "$(gated "$SHAR")" = "$r0" ] && echo "$out" | grep -q "#411 verdict reused at e30999999" && echo "$out" | grep -q "#412 verdict reused at e31000000" && echo "$out" | grep -q "#411 HELD: it changes src/shared.txt"'
check "DS-1248 AC1: and send no GitHub read for either PR" '[ -z "$(after "$m" | grep -E "(^| )41[12]( |$)|$SHAP|$SHAR")" ]'

# ---- DS-1266 AC4, AC3, AC6: an auto-merge turned off on the mirror's copy is read live first, and told to the mirror --
SHA331=e331111111111111111111111111111111111111; SHA332=e332222222222222222222222222222222222222
SHA333=e333333333333333333333333333333333333333
armed(){ jq --arg n "$1" --argjson v "$2" '.[$n].autoMerge = $v' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; }
WRITE_FIELDS="$CONFIRM_FIELDS,autoMergeRequest"
RV_CONFIG="$T/config-prod-yes.md"
tl_prs dis "331|$SHA331|SUCCESS"; armed 331 true; mirror_sync
rvloop; rvloop
first_write(){ grep -m1 -E "^pr (view $1 --repo acme/widgets --json $WRITE_FIELDS|merge $1 --repo acme/widgets --disable-auto)$" "$T/gh.log" | cut -d' ' -f2; }
check "DS-1266 AC4: held for a person with auto-merge armed, it is read live once, then its auto-merge turned off" \
  'echo "$out" | grep -q "#331 green and clean-reviewed at e33111111, HELD" && [ "$(grep -c -- "^pr view 331 --repo acme/widgets --json $WRITE_FIELDS$" "$T/gh.log")" = 1 ] && [ "$(grep -c "^pr merge 331 --repo acme/widgets --disable-auto$" "$T/gh.log")" = 1 ] && [ "$(first_write 331)" = view ]'
check "DS-1266 AC3: the turn-off is told to the mirror, whose next list holds the PR unread, so no copy from before it is used" \
  '[ -f "$T/mirror/requests/acme__widgets@331.json" ] && node "$B/mirror/reads.mjs" list acme/widgets --json number | jq -e ".[] | select(.number == 331) | .unread == true" >/dev/null'
tl_prs dis2 "332|$SHA332|SUCCESS"; armed 332 true; mirror_sync; armed 332 false
rvloop; rvloop
check "DS-1266 AC4: GitHub shows the auto-merge already off though the mirror's copy has it armed: nothing is turned off, and it says why" \
  'echo "$out" | grep -q "#332 auto-merge turn-off skipped: GitHub'\''s live read says no auto-merge is armed on it" && ! grep -q "^pr merge 332 .*--disable-auto" "$T/gh.log" && [ ! -e "$T/mirror/requests/acme__widgets@332.json" ]'
reads off
tl_prs dis3 "333|$SHA333|SUCCESS"; armed 333 true
rvloop; rvloop
check "DS-1266 AC6: reads off, the auto-merge is turned off as before, with no second read and nothing told to the mirror" \
  'grep -q "^pr merge 333 --repo acme/widgets --disable-auto$" "$T/gh.log" && ! grep -q -- "--json $WRITE_FIELDS$" "$T/gh.log" && [ ! -d "$T/mirror/requests" ]'
reads on

# ---- AC3, AC1: the epic PR a person merges, for holds its children carried, is gated at most once while unchanged --
# Last, as it gives the repo an origin: the batch's base (feat/E) must be on it for the queue to take it.
SHA308=e308888888888888888888888888888888888888
git init -q --bare -b main "$T/origin.git"; git -C "$T/repo" remote add origin "file://$T/origin.git"
git -C "$T/repo" push -q origin main; git -C "$T/repo" push -q origin main:feat/E
: > "$T/merges.log"; : > "$T/gh.log"; rm -rf "$SD" "$T/mirror"; q init mr-epic
q set-batch base=feat/E epic=T-300 feature=false 'promotion={"pr":308}'
q add T-31 Story A; q set T-31 branch=fix/T-31 state=done result.pr=310 merged_at=2026-11-06T10:00:00Z
q set T-31 'promotion_hold=deploys the stack — infra/**'
vp 308 "$SHA308" "$CLEAN"
jq -n --arg s "$SHA308" --arg pl "$T/vp-308.json" \
  '{ "308": { head: "feat/E", base: "main", sha: $s, state: "open", draft: false, title: "T-300: promote feat/E to main", payload: $pl, checks: [["test", "SUCCESS"]] } }' > "$T/prs.json"
RV_TICKETS="T-31"; RV_CONFIG="$T/config-prod-no.md"; mirror_sync
check "DS-1248 AC3: the epic batch is recorded on its base, with the epic PR as its promotion" \
  '[ "$(jq -r .base "$DESK_QUEUE")" = feat/E ] && [ "$(jq -r .promotion.pr "$DESK_QUEUE")" = 308 ]'
rvloop; rvloop
check "DS-1248 AC3: the carried-holds epic PR is held for the person, its green head recorded" \
  '[ -z "$(merged)" ] && echo "$out" | grep -q "epic PR #308 HELD: its children carried §4 Merge holds into feat/E" && [ "$(jq -r .promotion.hold_green.head "$DESK_QUEUE")" = "$SHA308" ]'
check "DS-1248 AC3: over two loops, unchanged, it is gated once and its verdict reused on the second" \
  '[ "$(gated "$SHA308")" = 1 ] && echo "$out" | grep -q "#308 verdict reused at e30888888"'
q set-batch promotion.owner=null; m=$(mark); mirror_sync; MERGE_DRIVER_PROMOTION_SECS=0 rvloop
# The one read is the disarm's, which decides a write: no verdict rests on it.
ARMED_FIELDS=state,headRefOid,autoMergeRequest
check "DS-1248 AC1: the look at its owner reads the mirror too, so the unchanged epic PR's verdict sends no GitHub read" \
  '[ "$(jq -r .promotion.owner.head "$DESK_QUEUE")" = "$SHA308" ] && [ "$(after "$m" | grep -E "(^| )308( |$)|$SHA308")" = "pr view 308 --repo acme/widgets --json $ARMED_FIELDS" ]'
# Auto-merge armed on GitHub after the mirror's copy, at each state that copy can be in: turned off that loop.
arm308(){ jq '."308".autoMerge = true' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"; }
disarmed308(){ [ "$(jq -r '."308".autoMerge' "$T/prs.json")" = false ] && echo "$out" | grep -q "#308 auto-merge disarmed: "; }
mirror_sync; arm308; rvloop
check "DS-1248: the epic PR only a person merges, armed since the mirror's copy, is read live and disarmed" 'disarmed308 && [ -z "$(merged)" ]'
# Its own copy unread, the open-PR list still fresh.
mirror_sync; arm308
jq '.prs["308"].fetched_at = "2026-01-01T00:00:00.000Z"' "$T/mirror/acme__widgets/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/mirror/acme__widgets/prs.json"
rvloop
check "DS-1248: and while its copy is unread, with no verdict read for it" \
  'disarmed308 && echo "$out" | grep -q "epic PR #308 could not be read — not merging it this loop" && [ -z "$(merged)" ]'
mirror_sync 180; arm308; rvloop
check "DS-1248: and while the whole open-PR list is unread" 'disarmed308 && echo "$out" | grep -q "the open PRs are unread this loop" && [ -z "$(merged)" ]'
# In a sweep, whose own list is unread first, each batch's loop still runs, and the sweep looks again in 60s.
q set-batch supervised=true; mirror_sync 180; arm308; rm -f "$T/sleeps"
out=$(DESK_CONFIG="$RV_CONFIG" MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --all-batches 2>&1)
check "DS-1248: and in a sweep whose list is unread, which is asked for again in 60s" \
  'disarmed308 && echo "$out" | grep -q "the open PRs are unread this sweep" && [ "$(head -1 "$T/sleeps")" = 60 ] && [ -z "$(merged)" ]'
mirror_sync

# ---- a feature's promotion PR, green in the mirror's copy, leaves draft only after one live read shows it so ----
SHA309=e309999999999999999999999999999999999999
{ cat "$T/config-prod-no.md"; printf '\n## 3b. Cost and autonomy\n| Field | Value |\n|---|---|\n| Promotion owner | `on` |\n'; } > "$T/config-po.md"
: > "$T/merges.log"; : > "$T/gh.log"; rm -rf "$SD" "$T/mirror"; q init mr-feature
q set-batch base=feat/E feature=true 'promotion={"pr":309}' "gate={\"state\":\"passed\",\"sha\":\"$SHA309\"}"
q add T-32 Story A; q set T-32 branch=fix/T-32 state=done result.pr=311 merged_at=2026-11-06T10:00:00Z
vp 309 "$SHA309" "$CLEAN"
jq -n --arg s "$SHA309" --arg pl "$T/vp-309.json" \
  '{ "309": { head: "feat/E", base: "main", sha: $s, state: "open", draft: true, title: "Feature: promote feat/E to main", payload: $pl, checks: [["test", "SUCCESS"]] } }' > "$T/prs.json"
OWNER_FIELDS=state,isDraft,headRefOid,baseRefName,statusCheckRollup,autoMergeRequest
drafted(){ jq -r '."309".draft' "$T/prs.json"; }
RV_TICKETS="T-32"; RV_CONFIG="$T/config-po.md"; mirror_sync
jq '."309".checks = [["test", "FAILURE"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
MERGE_DRIVER_PROMOTION_SECS=0 rvloop
check "DS-1248: a check failed on GitHub since the mirror's copy: the promotion PR stays in draft" \
  '[ "$(drafted)" = true ] && echo "$out" | grep -q "#309 promotion PR: GitHub'\''s live read does not show it open and green at e30999999"'
jq '."309".checks = [["test", "SUCCESS"]]' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
m=$(mark); mirror_sync; MERGE_DRIVER_PROMOTION_SECS=0 rvloop
check "DS-1248: green on GitHub too, it leaves draft after one live read" \
  '[ "$(drafted)" = false ] && [ "$(after "$m" | grep -c "^pr view 309 .*--json $OWNER_FIELDS$")" = 1 ]'
# A child joins, and auto-merge is armed on GitHub after the mirror's copy: seen and turned off at this look.
q add T-33 Story B; mirror_sync
jq '."309".autoMerge = true' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
MERGE_DRIVER_PROMOTION_SECS=0 rvloop
check "DS-1248: with a child not yet merged, auto-merge armed since the mirror's copy is read live and turned off" \
  '[ "$(jq -r ".\"309\".autoMerge" "$T/prs.json")" = false ] && echo "$out" | grep -q "#309 auto-merge disarmed: promotion PR, child(ren) T-33 not yet merged into feat/E"'
# Armed again while the whole open-PR list is unread: its owner still looks, live, and turns it off.
mirror_sync 180
jq '."309".autoMerge = true' "$T/prs.json" > "$T/prs.tmp" && mv "$T/prs.tmp" "$T/prs.json"
MERGE_DRIVER_PROMOTION_SECS=0 rvloop
check "DS-1248: and while the whole open-PR list is unread, the promotion PR's owner still disarms it" \
  '[ "$(jq -r ".\"309\".autoMerge" "$T/prs.json")" = false ] && echo "$out" | grep -q "the open PRs are unread this loop" && echo "$out" | grep -q "#309 auto-merge disarmed: promotion PR, child(ren) T-33 not yet merged into feat/E" && [ -z "$(merged)" ]'
mirror_sync

finish mirror
