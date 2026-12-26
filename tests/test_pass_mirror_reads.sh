#!/usr/bin/env bash
# suite: pass: mirror reads (a whole pass undrafting from the GitHub mirror's copy, one confirming read per write)
# layer: L3
# covers: desk/bin/pass.mjs desk/bin/pass/pr-facts.mjs desk/bin/pass/pr-read.mjs
# The real pass.mjs and queue.mjs with the machine's mirror reads on, a stub mirror store whose daemon is
# this shell, and a gh stub that counts every call: a clean draft is undrafted with its state and checks
# read from the mirror, one live read of its body and comments and one confirming read; a live read that
# contradicts it, and a copy over 2 minutes old, make no write. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"
pick_up
fr_gh; config_r
export DESK_CONFIG="$T/config-r.md" DESK_QUEUE="$T/queue-m.json" DESK_AUTOPILOT_STATE="$T/state-m"
export DESK_MACHINE="$T/machine.md" DESK_MIRROR_DIR="$T/mirror" DESK_MIRROR_SHADOW_DIR="$T/shadow"
printf '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `github-mirror-reads` | `on` | test |\n' > "$T/machine.md"
mkdir -p "$T/state-m/logs"
q init m; q add K-1; q set K-1 state=done lane=A branch=fix/K-1 result.pr=741
H=$H1

# mirrored <copy age in ms> [cadence in ms]: the mirror holds PR 741, a draft at $H whose review is clean,
# in a repo it refreshes that often.
mirrored(){
  rm -rf "$T/mirror"
  node --input-type=module -e '
    const [src, root, head, ago, pid, every] = process.argv.slice(1);
    const S = await import(`${src}/desk/bin/mirror/store.mjs`);
    const now = Date.now(), iso = (ms) => new Date(ms).toISOString();
    const body = ["<!-- desk-review:local -->", `<!-- desk-review:verdict v=1 sha=${head} p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex round=1 -->`, "**desk-review, round 1**"].join("\n");
    const value = { number: 741, state: "OPEN", draft: true, author: "ben", head_ref: "fix/K-1", head_sha: head, base_ref: "main", merge_state: "BLOCKED", mergeable: "MERGEABLE", body: "## Summary",
      reviews: [{ id: "PRR_741", author: "ben", state: "COMMENTED", body, submitted_at: iso(now), commit: head }], checks: { complete: true, contexts: [{ kind: "check", name: "tests", status: "COMPLETED", conclusion: "SUCCESS" }] } };
    S.writeMirror({ pid: Number(pid), started_at: iso(now - 3600000), cycle_at: iso(now), on: true }, root);
    S.writeRepo("acme__widgets", { repo: "acme/widgets", snapshot_at: iso(now), synced_at: iso(now), ...(every ? { cadence_ms: Number(every) } : {}) }, root);
    S.writePrs("acme__widgets", { prs: { 741: { value, fetched_at: iso(now - Number(ago)), source: "snapshot", fingerprint: "f" } } }, root);
  ' "$SRC" "$T/mirror" "$H" "$1" "$$" "${2:-}"
}
# The pass's reads of PR 741, by the fields asked for.
views(){ grep '^pr view 741 ' "$T/gh-calls" | sed 's/.*--json //' | tr '\n' ' '; }
run(){ frx 741 "$H" "$H" 'p0=0 p1=0 p2=0'; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1); }

mirrored 1000; run
check "DS-1267 AC1 a draft's state and checks come from the mirror: the reads are its body and comments, then one confirming read" \
  '[ "$(views)" = "body,comments state,headRefOid,mergedBy,isDraft,reviewDecision,statusCheckRollup,baseRefName,reviews " ] && ! grep -q "^run view" "$T/gh-calls"'
check "DS-1267 AC3 and it is marked ready after that read" 'grep -q "^pr ready 741 --repo acme/widgets" "$T/gh-calls"'
check "DS-1267 AC5 and the mirror is asked for a copy that shows the write" '[ -f "$T/mirror/requests/acme__widgets@741.json" ]'

q set K-1 undraft=null pr_status=null
mirrored 1000
# GitHub has moved on since the mirror's copy: the confirming read shows the PR merged.
frx 741 "$H" "$H" 'p0=0 p1=0 p2=0'; node -e 'const fs = require("fs"); const f = process.argv[1]; fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), state: "MERGED" }))' "$T/fr/741.json"
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1267 AC3 a live read that contradicts the decision skips the write and says so" \
  '! grep -q "^pr ready 741" "$T/gh-calls" && echo "$out" | grep -qF "marking it ready was skipped after its live read: it is merged"'
check "DS-1961 AC8 and as that read answered, the PR is not kept as unread" '[ "$(field K-1 pr_unread)" = null ]'

# failing <case pattern> <reason>: gh fails for the calls whose arguments match, until gh_back.
failing(){ mv "$T/stub/gh" "$T/stub/gh-ok"
  printf '#!/bin/sh\ncase "$*" in %s) echo "%s" >&2; exit 1 ;; esac\nexec "%s" "$@"\n' "$1" "$2" "$T/stub/gh-ok" > "$T/stub/gh"; chmod +x "$T/stub/gh"; }
gh_back(){ mv "$T/stub/gh-ok" "$T/stub/gh"; }
q set K-1 undraft=null pr_status=null
mirrored 1000; failing '*state,headRefOid,mergedBy*' 'HTTP 502: Bad Gateway'; run; gh_back
check "DS-1961 AC2 a draft whose confirming read before ready fails stays draft and is kept as unread, with that read's reason" \
  '! grep -q "^pr ready 741" "$T/gh-calls" && [ "$(field K-1 pr_unread.pr)" = 741 ] && [ "$(field K-1 pr_unread.why)" = "\"HTTP 502: Bad Gateway\"" ]'
q set K-1 undraft=null pr_status=null pr_unread=null
mirrored 1000; failing '*/issues/741/events*' 'HTTP 504: Gateway Timeout'; run; gh_back
check "DS-1961 AC3 so is one whose events cannot be read" '! grep -q "^pr ready 741" "$T/gh-calls" && [ "$(field K-1 pr_unread.why)" = "\"HTTP 504: Gateway Timeout\"" ]'

q set K-1 undraft=null pr_status=null
mirrored 130000; run
check "DS-1267 AC7 a copy over 2 minutes old is unread: no read of the PR, no write, and a refresh asked" \
  '[ -z "$(views)" ] && ! grep -q "^pr ready" "$T/gh-calls" && [ -f "$T/mirror/requests/acme__widgets@741.json" ]'

# ticked: the supervisor's batched read holds PR 741 as gh has it, so the pass knows it is a draft whatever
# the mirror's copy says of it.
ticked(){
  node -e 'const fs = require("fs"); const [from, to] = process.argv.slice(1); const now = new Date().toISOString();
    const v = { headRefName: "fix/K-1", baseRefName: "main", mergedAt: null, reviewDecision: "", author: { login: "ben" }, commits: [], comments: [], updatedAt: now, ...JSON.parse(fs.readFileSync(from, "utf8")) };
    fs.writeFileSync(to, JSON.stringify({ repo: "acme/widgets", at: now, prs: { 741: v } }))' "$T/fr/741.json" "$T/tick.json"
}
# runt: a pass in that tick.
runt(){ frx 741 "$H" "$H" 'p0=0 p1=0 p2=0'; ticked; : > "$T/gh-calls"; out=$(DESK_PR_TICK="$T/tick.json" node "$B/pass.mjs" 2>&1); }
UNDRAFT=headRefOid,headRefName,baseRefName,mergeable,mergeStateStatus,body,reviews,comments,statusCheckRollup

q set K-1 undraft=null pr_status=null pr_unread=null
mirrored 130000; runt
check "DS-1942 AC1 a draft whose copy is past the mirror's window is read live once, and decided on that read" \
  '[ "$(views | tr " " "\n" | grep -cx "$UNDRAFT")" = 1 ] && grep -q "^pr ready 741 --repo acme/widgets" "$T/gh-calls"'
check "DS-1942 AC1 and the pass never says it could not be read" '! echo "$out" | grep -qE "could not be read|was not read this pass"'
check "DS-1942 AC3 so nothing is kept of a failed read" '[ "$(field K-1 pr_unread)" = null ]'

q set K-1 undraft=null pr_status=null
mirrored 130000 300000; runt
check "DS-1942 AC2 the same copy inside the mirror's own cadence serves the draft, with its body and comments read" \
  '! views | grep -q "$UNDRAFT" && views | grep -q "^body,comments " && grep -q "^pr ready 741 --repo acme/widgets" "$T/gh-calls"'

q set K-1 undraft=null pr_status=null
mirrored 130000; frx 741 "$H" "$H" 'p0=0 p1=0 p2=0'; ticked; rm "$T/fr/741.json"
out=$(DESK_PR_TICK="$T/tick.json" node "$B/pass.mjs" 2>&1)
check "DS-1942 AC3 a draft whose live read fails too is kept as unread, and said once" \
  '[ "$(field K-1 pr_unread.pr)" = 741 ] && echo "$out" | grep -q "PR #741 (K-1) was not read this pass"'
was=$(field K-1 pr_unread.since)
out=$(DESK_PR_TICK="$T/tick.json" node "$B/pass.mjs" 2>&1)
check "DS-1942 AC3 and the next pass keeps when it began and says nothing of it" \
  '[ "$(field K-1 pr_unread.since)" = "$was" ] && ! echo "$out" | grep -q "was not read this pass"'

# With mirror reads off, a checks-pass park is read by the pass's own reader, over GitHub.
export DESK_MACHINE="$T/no-machine.md"
# A status read that fails live, on a PR never read before, keeps what gh said.
mv "$T/stub/gh" "$T/stub/gh-ok"
printf '#!/bin/sh\nif [ "$1 $2" = "pr view" ]; then echo "HTTP 502: Bad Gateway" >&2; exit 1; fi\nexec "%s" "$@"\n' "$T/stub/gh-ok" > "$T/stub/gh"; chmod +x "$T/stub/gh"
q set K-1 undraft=null pr_status=null 'pr_unread={"pr":741,"since":"2026-01-01T00:00:00.000Z","why":"x"}'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1942 AC3 past the hour a status that cannot be read live is the person's, with what gh said" \
  '[ "$(field K-1 pr_unread.why)" = "\"HTTP 502: Bad Gateway\"" ] && [ "$(field K-1 pr_unread.asked)" != null ] && [ "$(field K-1 pr_status)" = null ]'
mv "$T/stub/gh-ok" "$T/stub/gh"
q add K-2; q set K-2 state=parked lane=A branch=fix/K-2 'park={"question":"waiting on CI","clears_when":{"kind":"checks-pass","pr":742,"checks":["tests"]}}'
frx 742 "$H" "$H" 'p0=0 p1=0 p2=0'; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1267 AC6 with mirror reads off, a park waiting on a PR's checks clears once they pass" '[ "$(field K-2 park)" = null ]'

# A draft with no verdict at its head, its status read, whose live reviews fail before its review try; and
# a ready PR whose reviews fail as its fix try is chosen, which is after the draft's step.
q set K-1 undraft=null pr_status=null 'pr_unread={"pr":741,"since":"2026-01-01T00:00:00.000Z","why":"x"}'
q add K-3; q set K-3 state=done lane=A branch=fix/K-3 result.pr=743
frx 741 "$H" "$H0" 'p0=0 p1=0 p2=0'; frx 743 "$H" "$H" 'p0=0 p1=0 p2=0'
node -e 'const fs = require("fs"); const f = process.argv[1]; fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), isDraft: false }))' "$T/fr/743.json"
failing '*"--json state,headRefOid,reviews"|*reviewThreads*' 'HTTP 502: Bad Gateway'; out=$(node "$B/pass.mjs" 2>&1); gh_back
check "DS-1961 AC1 past the hour a draft whose live reviews cannot be read before a review try is the person's, with what gh said" \
  '[ "$(field K-1 pr_status.state)" = "\"OPEN\"" ] && [ "$(field K-1 pr_unread.why)" = "\"HTTP 502: Bad Gateway\"" ] && [ "$(field K-1 pr_unread.asked)" != null ] && [ "$(field K-1 state)" = "\"done\"" ]'
check "DS-1961 AC5 AC7 a ready PR whose reviews cannot be read is kept as unread in that pass" \
  '[ "$(field K-3 pr_unread.pr)" = 743 ] && [ "$(field K-3 pr_unread.why)" = "\"HTTP 502: Bad Gateway\"" ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1961 AC9 the pass whose live reviews answer drops the draft's record" '[ "$(field K-1 pr_unread)" = null ]'
# The ready PR's review counts a P1 it gives inline alone. gh answers its threads now, but fails the read of
# those inline comments.
frx 743 "$H" "$H" 'p0=0 p1=1 p2=0' inline
node -e 'const fs = require("fs"); const [f, to] = process.argv.slice(1); const v = { ...JSON.parse(fs.readFileSync(f, "utf8")), isDraft: false }; fs.writeFileSync(f, JSON.stringify(v));
  const reviews = { nodes: v.reviews.map((r) => ({ ...r, state: "COMMENTED", submittedAt: "2026-01-01T00:00:00Z", commit: { oid: v.headRefOid } })) };
  fs.writeFileSync(to, JSON.stringify({ data: { repository: { pullRequest: { headRefOid: v.headRefOid, reviewDecision: null, reviews, comments: { nodes: [] }, reviewThreads: { nodes: [] } } } } }))' "$T/fr/743.json" "$T/fr/743.threads"
mv "$T/stub/gh" "$T/stub/gh-plain"
printf '#!/bin/sh\ncase "$*" in *reviewThreads*) cat "%s"; exit ;; esac\nexec "%s" "$@"\n' "$T/fr/743.threads" "$T/stub/gh-plain" > "$T/stub/gh"; chmod +x "$T/stub/gh"
q set K-3 pr_unread=null
failing '*"on PullRequestReview {"*' 'HTTP 503: Service Unavailable'; out=$(node "$B/pass.mjs" 2>&1); gh_back
check "DS-1961 AC5 a ready PR whose review's inline comments cannot be read gets no fix try and is kept as unread" \
  '[ "$(field K-3 fix)" = null ] && [ "$(field K-3 pr_unread.pr)" = 743 ] && [ "$(field K-3 pr_unread.why)" = "\"HTTP 503: Service Unavailable\"" ]'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1961 AC9 and the pass that reads them drops its record" '! echo "$out" | grep -qF "inline comments could not be read" && [ "$(field K-3 pr_unread)" = null ]'

# A ready PR the merge driver was woken for three times over, whose review is clean at its head: the fix tries
# read its reviews, then the merge stall step's own live read of them fails.
git init -q --bare "$T/origin.git"; git remote add origin "$T/origin.git"
git checkout -q -b fix/K-4; git commit -q --allow-empty -m k4; H4=$(git rev-parse HEAD); git checkout -q main; git push -q origin main fix/K-4
q set K-3 state=done merged_at=2026-01-01T00:00:00Z pr_unread=null
q add K-4; q set K-4 state=done lane=A branch=fix/K-4 result.pr=744
frx 744 "$H4" "$H4" 'p0=0 p1=0 p2=0'
node -e 'const fs = require("fs"); const [f, to] = process.argv.slice(1); const v = { ...JSON.parse(fs.readFileSync(f, "utf8")), isDraft: false, mergeStateStatus: "CLEAN", baseRefName: "main" }; fs.writeFileSync(f, JSON.stringify(v));
  const reviews = { nodes: v.reviews.map((r) => ({ ...r, state: "COMMENTED", submittedAt: "2026-01-01T00:00:00Z", commit: { oid: v.headRefOid } })) };
  fs.writeFileSync(to, JSON.stringify({ data: { repository: { pullRequest: { headRefOid: v.headRefOid, reviewDecision: null, reviews, comments: { nodes: [] }, reviewThreads: { nodes: [] } } } } }))' "$T/fr/744.json" "$T/fr/744.threads"
# threads_from <n>: the first n - 1 reads of the PR's reviews in a pass answer, and the rest fail.
threads_from(){ : > "$T/threads-read"
  printf '#!/bin/sh\ncase "$*" in *"n=744 "*reviewThreads*) echo x >> "%s"; [ "$(wc -l < "%s")" -lt %s ] && { cat "%s"; exit; }; echo "HTTP 502: Bad Gateway" >&2; exit 1 ;; esac\nexec "%s" "$@"\n' \
    "$T/threads-read" "$T/threads-read" "$1" "$T/fr/744.threads" "$T/stub/gh-plain" > "$T/stub/gh"; chmod +x "$T/stub/gh"; }
mkdir -p "$T/state-m/merge-driver"
node -e 'const [f, head] = process.argv.slice(1); const at = Date.now() - 3600000; require("fs").writeFileSync(f, JSON.stringify({ 744: { head, since: at, wakes: 3, stalled_at: at } }))' "$T/state-m/merge-driver/ready-seen.json" "$H4"
threads_from 2; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1961 AC5 a stalled ready PR whose reviews the merge stall step cannot read is kept as unread in that pass, with that read's reason" \
  '[ "$(wc -l < "$T/threads-read")" -eq 2 ] && [ "$(field K-4 pr_unread.pr)" = 744 ] && [ "$(field K-4 pr_unread.why)" = "\"HTTP 502: Bad Gateway\"" ] && [ "$(field K-4 fix)" = null ]'
check "DS-1961 AC5 and the report gives the stall with GitHub's reason, and says once that the PR was not read" \
  'echo "$out" | grep -F "merge stall: PR #744 (K-4)" | grep -qF "HTTP 502: Bad Gateway" && [ "$(echo "$out" | grep -c "PR #744 (K-4) was not read this pass")" -eq 1 ]'
q set K-4 'pr_unread={"pr":744,"since":"2026-01-01T00:00:00.000Z","why":"x"}'
threads_from 2; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1961 AC5 past the hour it is the person's, from when the reads began to fail" \
  '[ "$(field K-4 pr_unread.since)" = "\"2026-01-01T00:00:00.000Z\"" ] && [ "$(field K-4 pr_unread.asked)" != null ] && echo "$out" | grep -qF "K-4: PR UNREAD"'
threads_from 9; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1961 AC9 and the pass whose merge stall step reads them drops its record" \
  '[ "$(wc -l < "$T/threads-read")" -ge 2 ] && [ "$(field K-4 pr_unread)" = null ]'

echo "pass mirror reads: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
