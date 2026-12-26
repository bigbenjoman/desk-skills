#!/usr/bin/env bash
# suite: pass: ticketless PRs (a whole pass with a stubbed gh PR list records the PRs no ticket owns)
# layer: L3
# The real pass.mjs and queue.mjs against a gh stub whose open-PR list holds one desk-opened PR no ticket
# owns, one a person opened, one under desk's handle without desk's body fence, and one a queued ticket
# owns: the pass records the first, and the unfenced one marked fence false, in the queue's
# ticketless_prs, says so once, writes nothing on a second pass, and drops them once merged or closed. A
# ticket done by another's PR is archived only once no PR of its own is open.
# Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"
pick_up

{ cat "$T/config.md"; printf '\n## 1. Identity\n| Field | Value |\n|---|---|\n| GitHub handle | `ben` |\n'; } > "$T/config-tl.md"
export DESK_CONFIG="$T/config-tl.md" DESK_QUEUE="$T/queue-tl.json" DESK_AUTOPILOT_STATE="$T/state-tl"
mkdir -p "$T/state-tl/logs"
# Every open PR, any author and any base, answered to the one open-PR list a pass sends (DS-1334 AC5):
# the pass keeps the handle's PRs into main itself. A search (--author, --search) is refused, as GitHub
# refuses searches long before ordinary reads. Each pr list is logged to $T/tl-lists.
cat > "$T/stub/gh" <<EOF
#!/bin/sh
case "\$*" in
  "pr list "*) echo "\$*" >> "$T/tl-lists" ;;
esac
case "\$*" in
  "pr list "*"--search"*|"pr list "*"--author"*) echo 'GraphQL: API rate limit exceeded for search' >&2; exit 1 ;;
  "pr list "*"--state open "*) cat "$T/tl-prs.json" ;;
  "pr list "*) echo '[]' ;;
esac
exit 0
EOF
chmod +x "$T/stub/gh"
node -e 'const fence = "<!-- desk-pr: body -->\nWhat it does.";
  const pr = (number, o = {}) => ({ number, title: `fix: change ${number}`, headRefName: `fix/change-${number}`, baseRefName: "main", body: fence, createdAt: "2026-11-20T10:00:00Z", author: { login: "ben" }, ...o });
  console.log(JSON.stringify([pr(10), pr(11, { author: { login: "someone" } }), pr(12, { body: "Bumps a dependency." }), pr(13, { title: "fix(T-50): the queue reads" }), pr(14, { baseRefName: "release" })]))' > "$T/tl-prs.json"
q init tl; q add T-50; q set T-50 state=triaged lane=A
listed='PR #10 (fix/change-10) into main was opened by a desk session and no ticket owns it'

out=$(node "$B/pass.mjs" 2>&1)
check "DS-836 AC1 a pass records the desk-opened PR no ticket owns, and says so" \
  '[ "$(bfield ticketless_prs.0)" = "{\"pr\":10,\"title\":\"fix: change 10\",\"branch\":\"fix/change-10\",\"since\":\"2026-11-20T10:00:00Z\"}" ] && echo "$out" | grep -qF "$listed"'
check "DS-1121 AC2 one under desk's handle without desk's fence is recorded fence false, to be listed only" \
  '[ "$(bfield ticketless_prs.1.pr)" = 12 ] && [ "$(bfield ticketless_prs.1.fence)" = false ]'
check "DS-836 AC3/AC4 a person's PR under another handle and a queued ticket's PR are not recorded" \
  '[ "$(bfield ticketless_prs.length)" = 2 ]'
check "DS-1334 AC2/AC5 the pass lists every open PR once, by state, with no --author, --base or --search" \
  '[ "$(grep -c -- "--state open " "$T/tl-lists")" = 1 ] && ! grep -qE -- "--author|--search|--state open.*--base" "$T/tl-lists"'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-836 AC5 a second pass keeps the records and does not say them again" \
  '[ "$(bfield ticketless_prs.length)" = 2 ] && ! echo "$out" | grep -qF "$listed"'
echo '[]' > "$T/tl-prs.json"
# The open-PR list is kept for LIST_MS (pass/pr-lists.mjs): the next pass past it reads it again.
find "$T" -type d -name pr-lists -prune -exec rm -rf {} +
out=$(node "$B/pass.mjs" 2>&1)
check "DS-836 AC2 once the PR is merged or closed, the next pass drops the record" '[ "$(bfield ticketless_prs)" = null ]'

# A ticket done by another's PR while its own is still open stays live, so that PR keeps its owner; it is
# archived once its own PR has closed, and not while the open PRs cannot be read.
tl_live(){ jq -r '.tickets | has("T-51")' "$DESK_QUEUE"; }
tl_pass(){ find "$T" -type d -name pr-lists -prune -exec rm -rf {} +; out=$(node "$B/pass.mjs" 2>&1); }
q add T-51; q set T-51 state=done branch=fix/change-10 merged_at=2026-11-21T10:00:00Z 'done_by={"pr":9,"why":"x"}'
node -e 'console.log(JSON.stringify([{ number: 10, title: "fix: change 10", headRefName: "fix/change-10", baseRefName: "main", body: "<!-- desk-pr: body -->", createdAt: "2026-11-20T10:00:00Z", author: { login: "ben" } }]))' > "$T/tl-prs.json"
tl_pass
check "DS-1951 a ticket done by another's PR stays live while its own is open, which is not recorded ticketless" '[ "$(tl_live)" = true ] && [ "$(bfield ticketless_prs)" = null ]'
echo 'not json' > "$T/tl-prs.json"; tl_pass
check "DS-1951 it stays live while the open PRs cannot be read" '[ "$(tl_live)" = true ]'
echo '[]' > "$T/tl-prs.json"; tl_pass
check "DS-1951 AC4 once its own PR has closed, the next pass archives it" '[ "$(tl_live)" = false ] && jq -e ".tickets[\"T-51\"].done_by.pr == 9" "${DESK_QUEUE%.json}.archive.json" >/dev/null'

echo "pass ticketless: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
