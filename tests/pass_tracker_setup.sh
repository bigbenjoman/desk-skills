# shellcheck shell=bash
# Shared setup for the pass tracker suites (tests/test_pass_tracker.sh and test_pass_tracker_merge.sh),
# each of which sources it after tests/pass_setup.sh: the preflight that reports its cost, Jira as the
# tracker with a stub desk-jira that answers from $T/jira, the gh that reads a blocker's PRs, and the
# helpers both suites' outside blocker cases use. Not a suite: tests/run.sh runs only tests/test_*.

# A spawn's preflight that reports its cost and turns, fails P-2 as a blocked preflight does, and says
# P-4 was skipped on a matching fingerprint. Every later spawn in the run goes through it.
preflight_worker(){
cat > "$T/desk/bin/spawn-worker.sh" <<'EOF'
if [ "$3" = preflight ] && [ "$1" = P-4 ]; then printf '[preflight] %s\n[preflight] skipped: its last pass had this fingerprint\n[preflight] pass\n' "$1"; exit 0; fi
if [ "$3" = preflight ] && [ "$1" = P-2 ]; then printf '[preflight] %s\n[preflight] cost=0.05 turns=2\n  W_IN   BLOCKED  FAIL (wanted OK)\n' "$1"; exit 1; fi
if [ "$3" = preflight ]; then printf '[preflight] %s\n[preflight] cost=0.4321 turns=9\n[preflight] pass\n' "$1"; exit 0; fi
echo "[spawn] ticket=$1"
EOF
}

# Jira as the tracker for the J- batch: its config, queue and state dir, and a desk-jira that logs
# each call to $T/jira-calls, fails while $T/jira-down exists (or only the blockers' search, while
# $T/jira-blockers-down does), and answers from $T/jira/<KEY>.json.
tracker_j(){
cat "$T/config.md" > "$T/config-j.md"
cat >> "$T/config-j.md" <<EOF

## 4. Tracker
| Field | Value |
|---|---|
| Tracker | \`jira\` |
| Ticket key pattern | \`J-[0-9]+\` |
EOF
export DESK_CONFIG="$T/config-j.md" DESK_QUEUE="$T/queue-j.json" DESK_AUTOPILOT_STATE="$T/state-j"
mkdir -p "$T/state-j/logs" "$T/state-j/triage" "$T/jira"
# A search answers `key in (...)` with each key's $T/jira/<KEY>.json that exists, as Jira leaves out an
# issue it does not show.
cat > "$T/jira-search.mjs" <<'EOF'
import { existsSync, readFileSync } from 'node:fs';
const [dir, jql] = process.argv.slice(2);
const keys = (/key in \(([^)]*)\)/.exec(jql)?.[1] ?? '').split(',').map((k) => k.trim()).filter(Boolean);
const issues = keys.filter((k) => existsSync(`${dir}/${k}.json`)).map((k) => ({ key: k, ...JSON.parse(readFileSync(`${dir}/${k}.json`, 'utf8')) }));
console.log(JSON.stringify({ issues }));
EOF
cat > "$T/stub/desk-jira" <<EOF
#!/bin/sh
echo "\$*" >> "$T/jira-calls"
[ -f "$T/jira-down" ] && { echo "jira: 503 Service Unavailable" >&2; exit 1; }
[ -f "$T/jira-blockers-down" ] && case "\$*" in *--fields=resolution*) echo "jira: 503 Service Unavailable" >&2; exit 1 ;; esac
[ "\$1" = get ] && cat "$T/jira/\$2.json"
[ "\$1" = search ] && exec node "$T/jira-search.mjs" "$T/jira" "\$2"
EOF
chmod +x "$T/stub/desk-jira"
}

# The gh for outside blockers: PR #600 an open draft, and a blocker's PRs, read by state, what
# $T/prs-x7.json says (none while it is missing).
blocker_gh(){
cat > "$T/stub/gh" <<EOF
#!/bin/sh
case "\$*" in
  "pr view 600 "*) echo '{"state":"OPEN","url":"https://github.com/acme/widgets/pull/600","isDraft":true,"reviewDecision":"REVIEW_REQUIRED","mergeable":"MERGEABLE","statusCheckRollup":[]}' ;;
  # DS-1332: a blocker's PRs are read by state, with no search, and matched to its key in intake.mjs.
  "pr list "*"--json number,title,headRefName,state,author,baseRefName"*) cat "$T/prs-x7.json" 2>/dev/null || echo '[]' ;;
  "pr list "*) echo '[]' ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$T/stub/gh"
}

# The batch's last pass record, or the field of it named.
pass_rec(){ jq -c --arg p "$1" "$JQ_AT"' .pass | at($p)' "$DESK_QUEUE"; }
# links <KEY> <BLOCKER> <category> <status> [<BLOCKER2> ...] writes the ticket's links; none with no blocker.
links(){ k=$1; shift; s=''; while [ $# -ge 3 ]; do s="$s${s:+,}{\"type\":{\"inward\":\"is blocked by\"},\"inwardIssue\":{\"key\":\"$1\",\"fields\":{\"status\":{\"name\":\"$3\",\"statusCategory\":{\"key\":\"$2\"}}}}}"; shift 3; done
  printf '{"fields":{"issuelinks":[%s]}}\n' "$s" > "$T/jira/$k.json"; q set "$k" outside_blockers_read=null outside_read=null; }
# resolved <KEY> <resolution>: the ticket as Jira has it once closed with that resolution.
resolved(){ printf '{"fields":{"assignee":null,"resolution":{"name":"%s"}}}\n' "$2" > "$T/jira/$1.json"; }
