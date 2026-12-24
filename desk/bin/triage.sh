#!/usr/bin/env bash
# Triage one ticket, read-only, before any worktree exists.
#
# Cheap and disposable: no worktree, no install, no branch. Runs against the primary
# checkout purely to read code. Writes a JSON record the orchestrator can act on
# without ever reading the ticket itself — that is what keeps its context flat.
#
#   triage.sh [--force] <TICKET>
#
# A ticket triaged before whose inputs are unchanged (triage-inputs.mjs: its text, comments, labels,
# Size, links, web links, parent and assignee, and the answers and calls recorded for it, hashed as the record's
# `inputs_hash`) runs no model pass: its record is kept, its Jira facts read again. --force triages it
# anyway, for a change outside those inputs (a canvas saved on the base, say).
#
# Exits 3 when Claude refused a pass at a usage limit, with a USAGE LIMIT line naming it and its reset;
# each pass's output is kept at $DESK_STATE/triage/<TICKET>.log.
# Exits 4 when a rule settled the ticket with no model call (triage-rules.mjs, at config §3b "Triage
# rules first" `on`), its verdict in $DESK_STATE/triage/<TICKET>.rules.json and a SETTLED BY RULE line.
# With config §4 "Triage semantic checker" set, its command is asked whether the scope matches the code
# and whether it repeats earlier work (triage-checker.mjs); the answers are the record's `semantic`, and
# never settle a ticket. Off, the default, triage logs that it skipped them.
# The record's model_calls says how many model calls its last run made (0 when it kept the record), and $DESK_STATE/triage/<TICKET>.calls
# says it however the triage exits, a failed one included. A run that made one is a row of $DESK_STATE/triage/runs.jsonl
# (triage-runs.mjs), which no later triage overwrites.
#
# Which ids are accepted, and where each one's text comes from (desk-env ticket-kind):
#   a key matching §4 Ticket key pattern          read from the tracker with desk-jira
#   an id matching §4 Other work id patterns       (e.g. `P1-M14-FIX-1`, `BUG-119-5`) and, with §4
#   or, with Tracker none, a lower-case kebab slug   Tracker none, a slug: read from the ticket file
#                                                    $DESK_STATE/tickets/<TICKET>.md, which the
#                                                    orchestrator writes before triage
#   `issue-<n>` with Tracker none                  GitHub issue n of this repo, via `gh issue view`
# With Tracker jira, an `issue-<n>` or slug from before it changed (one a batch holds, or an open
# issue) keeps its kind: desk-env ticket-kind decides. Ids are case-sensitive as written.
set -euo pipefail

# shellcheck source=desk-env.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/desk-env.sh"
desk_take_batch "$@" || exit 2
set -- ${DESK_ARGS[@]+"${DESK_ARGS[@]}"}
FORCE=''
[ "${1:-}" != --force ] || { FORCE=1; shift; }
TICKET="${1:?usage: triage.sh [--batch <name>] [--force] <TICKET>}"
KIND="$(node "$DESK_ENV_CLI" ticket-kind "$TICKET")" || exit 2
desk_apply_batch_base || exit 1
desk_load_paths || exit 1
# Read-only and foreground, so `ask` does not block it: the batch is confirmed once, at Stage 3, and
# that one question round needs triage's output to exist. `no` still refuses.
desk_require_headless triage || exit 1

MAIN="$DESK_REPO_ROOT"
STATE="$DESK_STATE"
BASE="origin/$DESK_DEFAULT_BRANCH"
# A config row desk-env.mjs does not know yet reads as the fallback.
cfg_opt() { local v; if v="$(desk_cfg "$1" 2>/dev/null)" && [ -n "$v" ]; then printf '%s' "$v"; else printf '%s' "${2:-}"; fi; }
TRACKER="$(cfg_opt tracker '')"
[ -n "$TRACKER" ] || { echo "FAIL: config §4 Tracker is not set — run /desk-setup (\`jira\` or \`none\`). Refusing to guess." >&2; exit 1; }
TRACKER="$(printf '%s' "$TRACKER" | tr 'A-Z' 'a-z')"
BRANCH_CONV="$(cfg_opt branch-names '<type>/<TICKET>-<kebab-slug>')"
REPO_DESC="$(cfg_opt repo-description '')"
# §4 Local services, for needs_services: cloud placement keeps a ticket local for a service config §3b
# "Cloud environment" does not provide (cloud-worker.mjs placement).
LOCAL_SERVICES="$(cfg_opt local-services none)"
INSTRUCTIONS="$(cfg_opt repo-instructions 'CLAUDE.md or AGENTS.md, where they exist')"
if [ "$KIND" = work-id ] || [ "$KIND" = slug ] || [ "$KIND" = issue ]; then
  if [ "$KIND" = issue ]; then
    ISSUE_NO="${TICKET#issue-}"
    READ_TICKET="Read the ticket, GitHub issue #$ISSUE_NO, with \`gh issue view $ISSUE_NO --repo $DESK_GH_REPO --comments\` (a later comment can settle or rule out what the description asks for)"
    STATUS_JSON='"<the issue state: open or closed>"'
    ASSIGNEE_JSON='"<the issue assignee GitHub login, or null if unassigned>"'
  else
    # Not a tracker key, so there is nothing to fetch: the text is whatever the orchestrator wrote.
    TICKET_FILE="$STATE/tickets/$TICKET.md"
    [ -f "$TICKET_FILE" ] || { echo "FAIL: '$TICKET' is not a tracker key ($KIND), so its text must be in $TICKET_FILE — write the ticket there first (a description of the work, and where it came from)" >&2; exit 1; }
    READ_TICKET="Read the ticket in $TICKET_FILE (it is not a tracker issue; this file is the whole ticket)"
    STATUS_JSON="null"
    ASSIGNEE_JSON="null"
  fi
  RELATED="If the ticket names another piece of work (\"follow-up from …\", an issue number), check whether it merged: \`git log --oneline $BASE --grep=<its name or number>\`"
  TYPE_HINT="Bug|Feature|Chore, your reading of the ticket"
else
  [ "$TRACKER" != none ] || { echo "FAIL: '$TICKET' reads as a tracker key but config §4 Tracker is none" >&2; exit 2; }
  READ_TICKET="Read the ticket with \`desk-jira get $TICKET\` and its comments with \`desk-jira comments $TICKET\` (a later comment can settle or rule out what the description asks for). Its \`parent\` line names the parent and its type (\`-\` when it has none); if it has one (an epic or a story), read the parent's description with \`desk-jira get <that key>\` for context only: this ticket's own criteria are its scope"
  RELATED="If the ticket names another ticket key (\"follow-up from <KEY>\"), check whether that one merged: \`git log --oneline $BASE --grep=<KEY>\` returning nothing means an unmerged dependency — name it in \`prior_art\`. It is not a lane signal: plan-batch holds the ticket behind a Jira-linked blocker in the batch, and acts on your \`blocker_needs\` for one outside it"
  TYPE_HINT="Jira issue type"
  STATUS_JSON='"<Jira status>"'
  ASSIGNEE_JSON='"<assignee display name, or null if unassigned>"'
fi
ROUTING="$DESK_SKILLS_DIR/desk-ticket/references/desk-ticket-routing.md"
OUT="$STATE/triage/$TICKET.json"
LOG="$STATE/triage/$TICKET.log"   # both passes' stream-json output: the first pass starts it afresh
SETTINGS="$STATE/workers/$TICKET.triage.settings.json"   # per repo, like the worker's
mkdir -p "$STATE/triage" "$STATE/workers"
# Every model call this triage makes, recorded in the record as model_calls, and in $CALLS_FILE however
# it exits, so a triage that fails or stops at a usage limit is counted too (intake.mjs modelCalls).
CALLS=0
CALLS_FILE="$STATE/triage/$TICKET.calls"
rm -f "$CALLS_FILE"
# Each of those calls gets its line in the usage ledger then too, a failed write said in $LOG. A run that made
# a model call is also appended to $STATE/triage/runs.jsonl (triage-runs.mjs), which no later triage
# overwrites, with the sessions its log started and its inputs hash, so every run is counted and one on
# unchanged inputs is seen as a repeat (control-plane-report.mjs).
calls_made() {
  local rc=$?
  printf "%s\n" "$CALLS" > "$CALLS_FILE" 2>/dev/null || true
  [ "$CALLS" -gt 0 ] || return 0
  node "$DESK_RUN_BIN/usage-ledger.mjs" triage "$TICKET" "$LOG" "$TRIAGE_START" "$ADMITTED" >> "$LOG" 2>&1 || true
  node "$DESK_RUN_BIN/triage-runs.mjs" append "$STATE" "$TICKET" --started "${TRIAGE_START:-}" --calls "$CALLS" --log "$LOG" \
    --rc "$rc" --hash "${INPUTS_HASH:-}" --out "$OUT" >/dev/null 2>&1 || true
}
trap calls_made EXIT
# The words both prompts put before the path to write, by which control-plane-records.mjs finds this record.
WRITES="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).writes)' "$DESK_RUN_BIN/triage-openings.json")" \
  || { echo "FAIL: $TICKET triage prompt's words could not be read from $DESK_RUN_BIN/triage-openings.json" >&2; exit 1; }

[ -f "$ROUTING" ] || { echo "FAIL: routing file missing at $ROUTING — is desk-ticket installed?" >&2; exit 1; }
# Where each Claude Design artifact the ticket links is snapshotted, found by URL: an epic's child
# reads the epic's snapshot, which is under the repo state and the epic's key, not its own. A lookup
# that cannot run (a GitHub issue, an unread ticket) leaves the general rule in the prompt.
DESIGN_READ="A Claude Design artifact's boards are saved under $STATE/designs/$TICKET/project/ when the orchestrator could read
  it, or in the repo under the Design canvases directory once a ticket has committed them
  (\`canvas.json\` lists the boards and their widths); read them there, never guess a design."
if [ "$KIND" != issue ] && SNAPS="$(node "$DESK_RUN_BIN/desk-design.mjs" snapshots "$TICKET" 2>/dev/null)" && [ -n "$SNAPS" ]; then
  DESIGN_READ="This ticket's Design section links these Claude Design artifacts; read each where it says, never guess a design
  (\`canvas.json\` lists the boards and their widths):"
  while IFS=$'\t' read -r url snap saved; do
    if [ "$snap" = - ] && [ -n "$saved" ] && [ "$saved" != - ]; then
      DESIGN_READ+=$'\n'"  - $url: saved as $saved, the folder a worker's worktree holds it in (on the base or published
    to a design ref, which setup unpacks there before the worker starts). It is saved: raise no unknown, park or
    lane reason saying it is missing, unsaved or not snapshotted."
    elif [ "$snap" = - ]; then
      DESIGN_READ+=$'\n'"  - $url: no snapshot. Read it in the repo under the Design canvases directory if a ticket has
    committed it; otherwise it is unread, so say so in \`unknowns\`."
    else
      DESIGN_READ+=$'\n'"  - $url: snapshotted, its boards under $snap/project/. Every board is there: raise no
    unknown, park or lane reason saying its boards are not snapshotted or need exporting."
    fi
  done <<< "$SNAPS"
fi

node "$DESK_RUN_BIN/worker-settings.mjs" triage --ticket "$TICKET" --out "$SETTINGS" >/dev/null \
  || { echo "FAIL: could not generate triage settings" >&2; exit 1; }
# Both passes are offered only the tools they use (worker-tools.mjs).
desk_tool_args triage || { echo "FAIL: could not read the tool list (worker-tools.mjs)" >&2; exit 1; }

# What is already settled for this ticket: the user's answers in its briefing (answer.mjs) and the
# calls logged for it (decisions.mjs), so a re-triage does not ask them again.
# Taken before this triage reads any answer: the record's `triaged_at`, so an answer saved while the
# pass runs counts as after it.
TRIAGE_START="$(node -e 'process.stdout.write(new Date().toISOString())')"
# The hash of what this triage reads, taken before it reads any of it (the answers below included), so
# a change while the pass runs reads as a change next time. A ticket that cannot be read has none, and
# is triaged as before.
# One process reads both (the hash first), as each costs mostly its imports.
INPUTS_BOTH="$(node "$DESK_RUN_BIN/triage-inputs.mjs" both "$TICKET" --state "$STATE" 2>/dev/null || true)"
INPUTS_HASH="${INPUTS_BOTH%%$'\n'*}"
case "$INPUTS_BOTH" in *$'\n'*) RECORDED="${INPUTS_BOTH#*$'\n'}" ;; *) RECORDED="" ;; esac
EARLIER="$STATE/triage/$TICKET.earlier.json"

# With every canvas snapshotted or saved on the base, an unknown or a lane (park) reason asking for
# boards to be snapshotted or exported is false, and would only park the ticket for the user. The lane
# stays: only the false clause goes from its reason. Run on a kept record too, since a snapshot taken
# since its triage is not an input.
drop_snapshot_asks() {
node - "$OUT" <<'SNAPPED_END'
const fs = require('fs');
const out = process.argv[2];
const d = JSON.parse(fs.readFileSync(out, 'utf8'));
const canvases = d.design?.canvases ?? [];
const UNTIL = /,?\s*\b(?:(?:held|parked|blocked|waiting)\s+)?until\b[^.;]*?\b(?:are|is|been)\s+snapshotted\b/gi;
const SNAP_ASK = /\bnot\s+(?:yet\s+|been\s+)*snapshotted\b|\bunsnapshotted\b|\buntil\b[^.;]*?\b(?:are|is|been)\s+snapshotted\b|\b(?:export\s+(?:or|and)\s+)?snapshot(?:\s+(?:or|and)\s+export)?\s+(?:the\s+|its\s+)?boards?\b/i;
if (canvases.length && canvases.every((c) => c.snapshot || c.saved)) {
  const said = [];
  if (Array.isArray(d.unknowns)) {
    const dropped = d.unknowns.filter((u) => SNAP_ASK.test(String(u)));
    if (dropped.length) {
      d.unknowns = d.unknowns.filter((u) => !SNAP_ASK.test(String(u)));
      said.push(`dropped ${dropped.length} unknown(s) asking for a snapshot`);
    }
  }
  if (typeof d.lane_reason === 'string' && SNAP_ASK.test(d.lane_reason)) {
    const kept = d.lane_reason.split(/\s*;\s*|(?<=\.)\s+/)
      .map((c) => c.replace(UNTIL, '').trim())
      .filter((c) => c && !SNAP_ASK.test(c));
    d.lane_reason = [...kept, 'every linked canvas is snapshotted or saved on the base'].join('; ');
    said.push(`dropped the lane ${d.lane} reason's ask for a snapshot`);
  }
  if (said.length) {
    fs.writeFileSync(out, `${JSON.stringify(d, null, 2)}\n`);
    console.log(`[triage] ${d.ticket}  ${said.join(', ')}: every canvas is snapshotted or saved`);
  }
}
SNAPPED_END
}

# The checks that need no model run first (triage-rules.mjs, config §3b "Triage rules first"), before a
# kept record too, whose inputs do not include the Repository field or the rules' mode: at `on`, a ticket
# they route, refuse or hold is settled with no model call, exit 4, leaving any earlier record as it was;
# at `shadow` they are recorded beside the model's call. A rules run that fails settles nothing.
RULES="$STATE/triage/$TICKET.rules.json"
rm -f "$RULES"
RULES_RC=0
(cd "$MAIN" && node "$DESK_RUN_BIN/triage-rules.mjs" "$TICKET") || RULES_RC=$?
# The semantic checks (triage-checker.mjs, config §4 "Triage semantic checker"): whether the scope
# matches the code and whether it repeats earlier work, asked of the checker command after the rules, so
# a verdict that disagrees with theirs is logged, and a rule that settles the ticket wins. Off, it logs that they were skipped.
# A checker that fails, times out or answers off the schema is logged, and triage goes on regardless.
SEMANTIC="$STATE/triage/$TICKET.semantic.json"
rm -f "$SEMANTIC"
semantic_checks() {
  (cd "$MAIN" && node "$DESK_RUN_BIN/triage-checker.mjs" run "$TICKET" --base "$BASE" "$@") \
    || echo "[semantic] $TICKET  the semantic checks did not run: triage proceeds on the code rules" >&2
}
case "$RULES_RC" in
  0) ;;
  4) semantic_checks
     SETTLED="$(node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(`${d.verdict}): ${d.why}`)' "$RULES")"
     echo "[triage] $TICKET settled by rule ($SETTLED  model calls: 0"
     echo "SETTLED BY RULE: $TICKET ($SETTLED" >&2
     exit 4 ;;
  *) echo "[triage] $TICKET  the rules did not run (exit $RULES_RC): the model triages it" >&2; rm -f "$RULES" ;;
esac
RULES_MODE=off
[ ! -f "$RULES" ] || RULES_MODE="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).mode ?? "off")' "$RULES" 2>/dev/null || echo off)"

# A hard lane rule (triage-rules.mjs hardLane: size L or XL, a pending priority proposal) sets the lane in
# code at `on`, on a fresh record or a kept one; exit 1 when there is none.
apply_hard_lane() {
node - "$OUT" "$RULES" <<'HARD_END'
const fs = require('fs');
const [out, rules] = process.argv.slice(2);
const h = JSON.parse(fs.readFileSync(rules, 'utf8')).hard_lane;
if (!h || !h.lane) process.exit(1);
const d = JSON.parse(fs.readFileSync(out, 'utf8'));
if (d.lane !== h.lane) d.lane_before_rule = d.lane;
d.lane = h.lane;
d.lane_reason = `rule: ${h.why}`;
d.lane_challenge = { verdict: 'CONFIRM', reason: 'set by rule, not by the challenge' };
fs.writeFileSync(out, JSON.stringify(d, null, 2));
console.log(`[triage] ${d.ticket}  lane ${h.lane} by rule: ${h.why}  (no lane challenge)`);
HARD_END
}

# How many model calls this run made (intake logs it; a kept record's run made none), and at `shadow`
# what the rules would have done, beside the model's lane, so the two can be compared before the rules act.
record_calls() {
node - "$OUT" "$RULES" "$RULES_MODE" "$CALLS" "$SEMANTIC" <<'CALLS_COUNT_END'
const fs = require('fs');
const [out, rules, mode, calls, semantic] = process.argv.slice(2);
const d = JSON.parse(fs.readFileSync(out, 'utf8'));
d.model_calls = Number(calls);
// The semantic checks this run made (a kept record's run asks none, so keeps those from its triage).
if (fs.existsSync(semantic)) d.semantic = JSON.parse(fs.readFileSync(semantic, 'utf8'));
delete d.rules;
// At `on`, a verdict outside an admission is recorded the same way: it did not act.
if (mode !== 'off' && fs.existsSync(rules)) {
  const r = JSON.parse(fs.readFileSync(rules, 'utf8'));
  d.rules = { mode, verdict: r.verdict ?? null, why: r.why ?? null, hard_lane: r.hard_lane ?? null };
  const said = [r.verdict ? `rule ${r.verdict} (${r.why})` : null, mode === 'shadow' && r.hard_lane ? `rule lane ${r.hard_lane.lane} (${r.hard_lane.why})` : null].filter(Boolean);
  if (said.length) console.log(`[rules] ${d.ticket} ${mode}: ${said.join(', ')} beside model lane ${d.lane}`);
}
fs.writeFileSync(out, `${JSON.stringify(d, null, 2)}\n`);
console.log(`[triage] ${d.ticket}  model calls: ${d.model_calls}`);
CALLS_COUNT_END
}

# The same inputs as the last triage that finished: no model pass. Only its Jira facts are read again,
# and an open blocker they now list with no call in blocker_needs sends it to a full triage after all.
# An earlier record set aside means the last triage failed, so there is nothing finished to keep.
if [ -z "$FORCE" ] && [ -n "$INPUTS_HASH" ] && [ -f "$OUT" ] && [ ! -f "$EARLIER" ] \
  && [ "$(node -e 'try { const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.stdout.write(String(d?.inputs_hash ?? "")); } catch {}' "$OUT")" = "$INPUTS_HASH" ]; then
  node "$DESK_RUN_BIN/ticket-facts.mjs" "$TICKET" \
    || { echo "FAIL: could not record $TICKET's Jira facts in $OUT" >&2; exit 1; }
  drop_snapshot_asks
  # A lane a hard lane rule set (apply_hard_lane) is kept only while that rule still sets one: switched to
  # off or shadow, or the rule no longer firing, the model's own lane is triaged again.
  HARD_NOW=0
  if [ "$RULES_MODE" = on ] && node -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).hard_lane?.lane ? 0 : 1)' "$RULES" 2>/dev/null; then HARD_NOW=1; fi
  if UNCALLED=$(node --input-type=module - "$OUT" "$DESK_RUN_BIN" "$HARD_NOW" 2>&1 <<'KEPT_END'
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [out, bin, hardNow] = process.argv.slice(2);
const { uncalledBlockers } = await import(pathToFileURL(join(bin, 'batch-state.mjs')).href);
const d = JSON.parse(readFileSync(out, 'utf8'));
if (String(d.lane_reason ?? '').startsWith('rule: ') && hardNow !== '1') { console.log('its lane was set by a rule that no longer sets it'); process.exit(1); }
const missing = uncalledBlockers(d);
if (missing.length) { console.log(`open blocker(s) ${missing.join(', ')} have no call`); process.exit(1); }
console.log(`[triage] ${d.ticket}  inputs unchanged since its triage at ${d.triaged_at ?? 'an unknown time'}: record kept, no triage run (lane ${d.lane})`);
KEPT_END
  ); then
    printf '%s\n' "$UNCALLED"
    semantic_checks --kept
    if [ "$RULES_MODE" = on ]; then apply_hard_lane || true; fi
    record_calls || { echo "FAIL: could not record $TICKET's model calls in $OUT" >&2; exit 1; }
    exit 0
  fi
  echo "[triage] $TICKET  inputs unchanged, but $UNCALLED: triaging again"
fi

# What the earlier triage left open (its unknowns and person steps), so a re-triage carries them unless
# the ticket now settles them. The earlier record is kept aside (EARLIER) from the moment this pass
# replaces it until this triage succeeds, so a failed run does not lose them; while it is aside it is the
# last record a triage finished, never a failed pass's record left at $OUT. An answer saved since that
# triage (its `triaged_at`; a record from before the stamp, its file time) settles its unknowns, as
# answer.mjs does.
EARLIER_SRC="$OUT"
[ ! -f "$EARLIER" ] || EARLIER_SRC="$EARLIER"
read -r -d '' EARLIER_JS <<'EARLIER_END' || true
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [earlier, brief, bin] = process.argv.slice(-3);
const { triageCalls } = await import(pathToFileURL(join(bin, 'decisions.mjs')).href);
const { answerEntriesSince } = await import(pathToFileURL(join(bin, 'handoff.mjs')).href);
let d;
try { d = JSON.parse(readFileSync(earlier, 'utf8')); } catch { process.exit(0); }
if (!d || typeof d !== 'object' || Array.isArray(d)) process.exit(0);
const since = Number.isNaN(Date.parse(d.triaged_at ?? '')) ? statSync(earlier).mtime.toISOString() : d.triaged_at;
const answered = existsSync(brief) && answerEntriesSince(readFileSync(brief, 'utf8'), since).length > 0;
const asked = triageCalls(d).ask.map((u) => u.trim()).filter(Boolean);
const unknowns = answered ? [] : [...new Set(asked)];
const steps = (Array.isArray(d.ben_steps) ? d.ben_steps : [])
  .filter((s) => s && typeof s.step === 'string' && s.step.trim() && typeof s.blocker === 'string' && s.blocker.trim())
  .map((s) => ({ step: s.step.trim(), blocker: s.blocker.trim() }));
process.stdout.write(JSON.stringify({ unknowns, ben_steps: steps, answered: answered ? asked.length : 0 }));
EARLIER_END
OPEN='{"unknowns":[],"ben_steps":[],"answered":0}'
if [ -f "$EARLIER_SRC" ]; then
  OPEN="$(node --input-type=module -e "$EARLIER_JS" "$EARLIER_SRC" "$STATE/briefings/$TICKET.md" "$DESK_RUN_BIN")" \
    || { echo "FAIL: could not read $TICKET's earlier triage record at $EARLIER_SRC" >&2; exit 1; }
  [ -n "$OPEN" ] || OPEN='{"unknowns":[],"ben_steps":[],"answered":0}'
fi
OPEN_LIST="$(node -e 'const o=JSON.parse(process.argv[1]); console.log([...o.unknowns.map((u)=>`- unknown: ${u}`), ...o.ben_steps.map((s)=>`- person step: ${s.step}`)].join("\n"))' "$OPEN")"
OPEN_SECTION=''
if [ -n "$OPEN_LIST" ]; then
  read -r -d '' OPEN_RULE <<'OPEN_RULE_END' || true
Nothing recorded has settled these since. Keep each one in `unknowns` or `ben_steps`, worded as it is
here, unless the ticket's text now answers the question or removes the step. For each one you leave
out, add `{"item": "<it, worded as it is here>", "why": "<the ticket text that answers or removes it, quoted>"}`
to a `dropped_earlier` list in the record. One left out with no entry there is carried into your
record as it was.
OPEN_RULE_END
  OPEN_SECTION=$'\n'"**Still open from $TICKET's earlier triage.** $OPEN_RULE"$'\n\n'"$OPEN_LIST"$'\n'
fi

# The checker's answers reach the model as advice; the rules have already run, and none of it settles anything.
semantic_checks
SEMANTIC_SECTION="$(node "$DESK_RUN_BIN/triage-checker.mjs" prompt "$TICKET" 2>/dev/null || true)"
[ -z "$SEMANTIC_SECTION" ] || SEMANTIC_SECTION=$'\n'"$SEMANTIC_SECTION"$'\n'

read -r -d '' PROMPT <<PROMPT_END || true
Triage ticket $TICKET in $DESK_GH_REPO${REPO_DESC:+ ($REPO_DESC)}. Read-only: change nothing, create
no branch or worktree.

You already have the memory index and the desk-* skills. **Read $ROUTING and apply its lane
rules as written** — do not work from a summary of them. $READ_TICKET, then read enough of the code
to judge the lane. Enough to judge it, not to fix it.

You are running in $MAIN, the primary checkout. Run git there as plain \`git <subcommand>\`: pointing
git at a directory with its -C option is refused, and so is anything that writes, fetching included.
The orchestrator fetches before triage, so $BASE should be current; the working tree may not be. Read
code as it is on $BASE: \`git ls-tree -r --name-only $BASE -- <dir>\`, \`git show $BASE:<path>\`,
\`git grep -n <pattern> $BASE -- <path>\`. If $BASE looks stale, say so rather than claiming
something does not exist.

Things that are not in that file and matter here:

- **Judge the lane as if every item in \`unknowns\` were already answered.** Missing information
  belongs in \`unknowns\`, never in the lane. A net-new endpoint or a security dimension is
  ordinary engineering, not lane C. Reserve C/D for their structural signals.
- **Lane C means a person must agree something before code exists**: a feature sized L or XL (the
  ticket's Size; with none, size the remaining work, judged from the code, against these meanings
  of the scale. L: spans layers, or needs a decision first. XL: not one thing - split it. An item in
  \`unknowns\` is judged as answered, so it is not that decision), an intermittent bug, or
  stated behaviour that looks wrong. Nothing else is lane C:
  - **Spanning more than one app or package is not lane C at size M or smaller.** With no Size,
    spanning packages alone is not spanning layers. The L to expect is UI, API and schema.
    A slice through UI and API with its decision clear is M. Pick
    A or B, and name the packages in \`lane_reason\`.
  - **Unmerged blockers do not make a ticket L or XL.** They hold the ticket until they merge and
    never change its lane: name them in \`prior_art\`, not in \`unknowns\` or \`lane_reason\`.
  - **Judge each open "is blocked by" link in \`blocker_needs\`**, keyed by the blocker's key; every
    open blocker needs a call, and a record missing one is refused. \`needs\` is one of three values:
    \`"build"\` when this ticket cannot be built or verified until that blocker is done (it builds
    what this ticket uses, or changes the same files); \`"merge"\` when this ticket can be built and
    verified now but must not merge before it (it lands an order, a rollout or a contract this ticket
    relies on in production, touching none of its files); \`"none"\` when it touches none of this
    ticket's files and nothing here waits on it. \`why\` says which, in one line. A blocker outside
    the batch needed to build holds the ticket until it is done; one needed only to merge holds its
    merge; one not needed lets it start.
  - **A step from the routing file's "Steps only the user can take" list** goes in \`ben_steps\`, one
    entry per step, each with a proposed blocker ticket for the user. It does not set the lane: the
    rest of the ticket keeps the lane it would otherwise get.
- **A change that adds or edits any file under \`.claude/\` is lane C**, whatever its size: the
  harness write-protects \`.claude/\` for a headless worker, and no setting or allow rule unlocks it,
  so only an interactive \`desk-ticket\` session can build it. List those paths in \`files_in_scope\`
  and start \`lane_reason\` with "the harness write-protects .claude/ for workers".
- **Only five topics wait for the user; every other call is taken.** Before listing an unknown,
  check whether the repo's own instructions ($INSTRUCTIONS), a memory or what is already settled
  for this ticket (below) answers it. Would any reasonable engineer just pick one and note it in the
  PR? Then pick it, and it is not an unknown. Otherwise write it as \`{"question", "category",
  "options", "recommended"}\`, where \`category\` is an ask category (\`money\`, \`legal\` for legal
  or regulatory, \`production\` for production data or credentials, \`customer-copy\` for customer
  copy where length means cost, \`user-fact\` for a fact only the user holds, such as missing
  product, catalog or copy data) or a take category (\`product\`, \`design\`, \`wording\`,
  \`review\`, \`engineering\`, \`scope\`, \`tracker\`). A take-category call with a recommendation
  you can defend is taken: \`recommended\` names your option, the worker builds it and it is logged
  as a decision, and it never stops the ticket. \`recommended\` is null only for an ask category,
  or when you have no recommendation you can defend: those wait for the user. Two well-aimed
  questions beat five.
  - **A call an acceptance criterion reserves for the person's record is asked, not taken**,
    whatever its category: where a criterion says the value must be recorded by the user (under
    the ticket's Decisions, say) and nothing already settled for this ticket records it, list it
    with \`"reserved": true\` and your \`recommended\` option. A triage call is not that record.
- **A design attached to a ticket is not by itself lane D.** Where UI tickets routinely carry a
  design (a Figma frame, or a Claude Design artifact), treating one as sufficient on its own parks
  most of the board. D is for a new screen, section or component the design specifies; a change to
  an existing screen that links a design, implemented across a handful of files, is lane A.
  $DESIGN_READ
- **Labels are a hint, not a verdict.** An effort label encodes the estimate made when the ticket was
  written, and a waiting-on-design label means just that. Read the body anyway: a ticket labelled
  small can really be a redesign, or not a code fix at all.
- **Look for prior art before sizing the ticket.** Another branch may already have done part of
  this, or done it the opposite way — that changes the lane and the scope more than anything in the
  description does. \`git for-each-ref --sort=-committerdate --count=40 --format='%(refname:short)' refs/heads refs/remotes\`,
  then for any branch whose name or ticket looks related, \`git diff --stat $BASE...<branch>\` and
  check whether it touches your \`files_in_scope\`. $RELATED.
- **Size the ticket AFTER prior art, not before.** This is the step that gets skipped: prior art is
  researched, written into \`prior_art\`, and then the lane is chosen from the ticket description as
  though nothing had been found. Half-built is the common case here — a builder, route, model or
  helper that already exists turns "new feature that spans layers" into an extension
  you can name file by file, which is lane A. Before writing lane C or D on a size signal, state
  what is genuinely missing *given what already exists*. If \`prior_art\` is non-empty and the lane
  is still C or D, \`lane_reason\` must say why the prior art does not shrink it.
- **Check for existing coverage: code on $BASE that already does what the ticket asks**, in another
  directory or suite as well as in \`files_in_scope\`. From the ticket's outcome and its Build on
  section (or, with neither, its acceptance criteria), list the concrete targets it names: routes,
  pages, commands, endpoints, file globs. Search this repo's own files for code already exercising
  them: tests, e2e suites, journey or harness definitions, CI workflows (\`git grep -n <target> $BASE\`,
  \`git ls-tree -r --name-only $BASE\` for the suites there are). For each place that does, add an
  \`existing_coverage\` entry: its repo-relative \`path\` (the file or directory on $BASE), \`target\`
  (the plural noun the counts count, and what that place does with them, e.g. "routes already scanned
  by its journeys"), \`covered\` (how many of the ticket's targets it exercises) and \`total\` (how many
  targets the ticket names). Count, do not estimate: the script works out the share, and a ticket
  half covered or more is refused for the person to decide on. A place covering none is no entry.
- **"Already fixed" is not a lane, and not a question.** For each acceptance criterion the code on
  $BASE seems to satisfy, add an \`already_met\` entry naming the criterion and the file:line that
  satisfies it, and keep the lane you would otherwise pick. When every criterion is met, set
  \`verify_only\` to true: the ticket is admitted as a verify-only task whose worker proves each
  criterion with a test and changes code only where one fails. Nothing in a batch closes a ticket on
  a triage opinion, and none of this goes in \`unknowns\`.
- **Name the change's blast radius in \`change_kind\`**: the largest of these the change makes, from
  the code you read, not the ticket's wording. plan-batch merges the batch in this order.
  \`relocate\`: moves, renames or deletes files or whole directories, or adds a new shared package.
  \`schema\`: changes a schema, a migration, or a persisted or wire format others read.
  \`shared\`: changes code, components, primitives or translation files more than one surface uses.
  \`surface\`: ordinary work on one surface.
${RECORDED:+
**Already settled for $TICKET.** These bind: raise no unknown they answer, on the same acceptance
criterion or any other, and judge the lane and scope with them applied.

$RECORDED
}$OPEN_SECTION$SEMANTIC_SECTION
${WRITES}$OUT —no prose, no code fence:

{
  "ticket": "$TICKET",
  "type": "<$TYPE_HINT>",
  "status": $STATUS_JSON,
  "assignee": $ASSIGNEE_JSON,
  "summary": "<one line>",
  "lane": "A|B|C|D|E",
  "lane_reason": "<the specific signal that chose it, in the routing file's terms>",
  "branch": "<this repo's branch convention, $BRANCH_CONV, with <TICKET> = $TICKET and every other <...> placeholder filled in: <type> from the issue type, a slug as two to five lower-case kebab words of the summary. No < or > and no spaces may remain>",
  "files_in_scope": ["repo-relative paths you expect to change"],
  "change_kind": "relocate|schema|shared|surface",
  "change_kind_reason": "<one clause: what it moves, the schema or shared code it changes, or the surface it touches>",
  "unknowns": [{"question": "<one line>", "category": "<an ask or take category, above>", "options": ["<at least two>"], "recommended": "<one of options, or null>", "reserved": <true only for a call a criterion reserves for the user's record>}],
  "already_met": ["<an acceptance criterion the code already satisfies>: <file:line>"],
  "verify_only": <true only when every acceptance criterion is in already_met>,
  "drafted_criteria": <null when the ticket has an Acceptance criteria section; otherwise ["Given <state>, when <action>, then <testable result>", one per outcome its goal and proposal state], or [] when its text states no testable outcome>,
  "prior_art": ["<branch or PR that already touches these files, and in one clause what it does — opposite intent, same intent, or partial. Empty if none found.>"],
  "existing_coverage": [{"path": "<file or directory on $BASE>", "target": "<the plural noun counted, and what it does with them>", "covered": <how many of the ticket's targets it exercises>, "total": <how many targets the ticket names>}],
  "blocker_needs": {"<KEY of an open blocker>": {"needs": "build|merge|none", "why": "<one line>"}},
  "ben_steps": [{"step": "<a step only the user can take, from the routing file's list>", "blocker": "<the proposed blocker ticket's summary: what the user does, and what it unblocks>"}],
  "renders": <true if the change alters what a user sees, so Stage 5 evidence is required>,
  "sized": "<XS|S|M|L|XL: the ticket's Size where it has one, else your size of the remaining work, judged from the code on the scale above>",
  "needs_db": <true if verifying it needs a database, seed, or integration test>,
  "needs_services": [<the name of each of this repo's local services ($LOCAL_SERVICES) that verifying it needs running, the name only, without its port>],
  "needs_local": <null, or one clause naming what verifying it needs that only this computer has, beyond the browser and dev server a rendered change's screenshots need, the database and the services the three fields above cover (never name those here): local stub binaries, a clone of another repo to read, anything else. A cloud session has the repo from GitHub, and only what config §3b "Cloud environment" says its environment provides>
}

files_in_scope drives collision detection across the batch, so be concrete and do not pad it.
unknowns, already_met, existing_coverage and needs_services are [] when there are none.
drafted_criteria is written into the ticket as desk's draft, so draft each from the ticket's own words:
a value, name or number its text does not hold is never guessed, and an outcome it leaves open is not one.
ben_steps is [] when the ticket needs no step only the user can take.
blocker_needs has one entry per open "is blocked by" link, and is {} when the ticket has none.
PROMPT_END

# Both passes run on the login a new worker would start on (call-login.mjs): the repo's subscription,
# at its limit too, never a second Claude login.
# With one login and no subscriptions file they run on this shell's own, as they always have. A
# subscription no login here is signed in to runs neither: triage never falls back to another login.
CALL_LOGIN="$(node "$DESK_RUN_BIN/call-login.mjs" dir --fixed 2>/dev/null)" || { echo "FAIL: could not verify the configured triage route" >&2; exit 1; }
case "$CALL_LOGIN" in
  keep) ;;
  '') echo "FAIL: could not verify a fixed triage route" >&2; exit 1 ;;
  none:*) echo "FAIL: $TICKET not triaged: ${CALL_LOGIN#none: }, and triage never runs on another login" >&2; exit 1 ;;
  default) unset CLAUDE_CONFIG_DIR ANTHROPIC_API_KEY OPENAI_API_KEY CODEX_HOME ;;
  *) export CLAUDE_CONFIG_DIR="$CALL_LOGIN"; unset ANTHROPIC_API_KEY OPENAI_API_KEY CODEX_HOME ;;
esac
# Both passes end within minutes, so they write the 5-minute prompt cache, cheaper than the 1-hour one.
export FORCE_PROMPT_CACHING_5M=1

cd "$MAIN"
# An earlier triage's record would read as this pass's, and hide a pass that wrote nothing. The last
# finished one goes aside until this pass succeeds; one already aside means $OUT is a failed pass's.
# With none to set aside, a `null` goes there, so a record this pass leaves refused at $OUT is never
# read as a finished one by the retry: `null` carries nothing.
if [ -f "$EARLIER" ]; then rm -f "$OUT"; elif [ -f "$OUT" ]; then mv -f "$OUT" "$EARLIER"; else printf 'null\n' > "$EARLIER"; fi
# No --allowedTools: it would grant every Bash command and Write outright, overriding the
# read-only triage settings. The settings file alone decides what triage may run.
# Its status is kept so a pass cut off at the timeout (desk_timeout's 124, or 137) is said as one.
FIRST_RC=0
# The admission these calls are charged to, read before they start: the ticket can be dropped and added
# again while they run.
ADMITTED="$(node "$DESK_RUN_BIN/usage-ledger.mjs" admission "$TICKET" 2>/dev/null || true)"
CALLS=$((CALLS + 1))
desk_timeout 600 node "$DESK_RUN_BIN/claude-policy.mjs" -p "$PROMPT" \
  --setting-sources "" --strict-mcp-config \
  ${DESK_TOOL_ARGS[@]+"${DESK_TOOL_ARGS[@]}"} \
  --settings "$SETTINGS" \
  --permission-mode dontAsk \
  --add-dir "$STATE" --add-dir "$DESK_SKILLS_DIR" \
  --max-budget-usd "${AUTOPILOT_TRIAGE_BUDGET_USD:-3}" \
  --output-format stream-json --verbose > "$LOG" 2>&1 < /dev/null || FIRST_RC=$?

# A pass Claude refused at a usage limit is not a failed triage: usage-limit.mjs reads the log, and a
# limit the run never resumed from is said with its reset time, for exit 3.
at_limit() {
  node --input-type=module - "$LOG" "$DESK_RUN_BIN" "$TICKET" <<'LIMIT_END'
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [log, bin, ticket] = process.argv.slice(2);
const { usageLimit, limitName, resetText } = await import(pathToFileURL(join(bin, 'usage-limit.mjs')).href);
let text = '';
try { text = readFileSync(log, 'utf8'); } catch { /* no log: not a limit */ }
const l = usageLimit(text).last;
if (l?.kind !== 'limit' || l.resumed) process.exit(1);
// The login it ran on (call-login.mjs), which it waits for.
let on = '';
try { on = ` ${(await import(pathToFileURL(join(bin, 'call-login.mjs')).href)).limitNote()}`; } catch { /* unread: no login named */ }
console.error(`USAGE LIMIT: ${ticket} triage stopped at ${limitName(l.type)}${on}${l.resetsAt != null ? `, which resets at ${resetText(l.resetsAt)}` : ''} (log: ${log})`);
LIMIT_END
}
# A pass the API refused outright (HTTP 401 or 403, a Cloudflare page) is the login, not a limit:
# usage-limit.mjs apiRefusal reads the log and says which status.
refused() {
  node --input-type=module - "$LOG" "$DESK_RUN_BIN" <<'REFUSED_END'
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [log, bin] = process.argv.slice(2);
const { apiRefusal } = await import(pathToFileURL(join(bin, 'usage-limit.mjs')).href);
let text = '';
try { text = readFileSync(log, 'utf8'); } catch { /* no log: not a refusal */ }
const r = apiRefusal(text);
if (!r) process.exit(1);
console.log(r.why);
REFUSED_END
}

if [ ! -f "$OUT" ]; then
  at_limit && exit 3
  if REFUSED_WHY="$(refused)"; then
    echo "FAIL: $TICKET produced no triage record: $REFUSED_WHY. That is the login, not the session limit: sign it in again, and if the call is still refused the API is turning away this machine's connection (log: $LOG)" >&2
    exit 1
  fi
  case "$FIRST_RC" in 124|137) echo "FAIL: $TICKET produced no triage record: claude timed out after 600s (log: $LOG)" >&2; exit 1 ;; esac
  echo "FAIL: $TICKET produced no triage record at $OUT (an empty run can also be the account session limit)" >&2
  exit 1
fi
node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(!"ABCDE".includes(d.lane)||d.lane.length!==1) throw new Error("bad lane"); if(!d.branch) throw new Error("no branch"); if(!["relocate","schema","shared","surface"].includes(d.change_kind)) throw new Error("bad change_kind"); const s=d.ben_steps; if(s!==undefined&&!(Array.isArray(s)&&s.every((x)=>x&&typeof x.step==="string"&&x.step.trim()&&typeof x.blocker==="string"&&x.blocker.trim()))) throw new Error("bad ben_steps");' "$OUT" \
  || { echo "FAIL: $TICKET triage record is malformed" >&2; exit 1; }
# Each call in blocker_needs is one of batch-state.mjs's BLOCKER_CALLS. Its readers still take a record
# written before the three calls, with a boolean, but a fresh one must give a call.
node --input-type=module - "$OUT" "$DESK_RUN_BIN" <<'CALLS_END' \
  || { echo "FAIL: $TICKET triage record is malformed" >&2; exit 1; }
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [out, bin] = process.argv.slice(2);
const { BLOCKER_CALLS } = await import(pathToFileURL(join(bin, 'batch-state.mjs')).href);
const n = JSON.parse(readFileSync(out, 'utf8')).blocker_needs;
if (n !== undefined && !(n && typeof n === 'object' && !Array.isArray(n) && Object.values(n).every((x) => x && typeof x === 'object' && BLOCKER_CALLS.includes(x.needs)))) throw new Error('bad blocker_needs');
CALLS_END
# Only the questions the user must answer stay in `unknowns`, as strings every reader of the record
# takes them as; each call taken on its recommendation goes to `decided`, logged when the ticket is
# admitted. `verify_only` holds only with criteria named in `already_met`. `existing_coverage` keeps
# only findings with whole counts (batch-state.mjs coverageOf) whose path is on the base, each with its share.
node --input-type=module - "$OUT" "$DESK_RUN_BIN" "$BASE" <<'CALLS_END' || { echo "FAIL: $TICKET triage record's questions could not be split" >&2; exit 1; }
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [out, bin, base] = process.argv.slice(2);
const { triageCalls } = await import(pathToFileURL(join(bin, 'decisions.mjs')).href);
const { coverageOf, coverageLine } = await import(pathToFileURL(join(bin, 'batch-state.mjs')).href);
const d = JSON.parse(readFileSync(out, 'utf8'));
const onBase = (p) => spawnSync('git', ['cat-file', '-e', `${base}:${p.replace(/^\.\/+|\/+$/g, '')}`], { stdio: 'ignore' }).status === 0;
const coverage = coverageOf(d).filter((c) => onBase(c.path));
d.existing_coverage = coverage.map(({ path, target, covered, total, share }) => ({ path, target, covered, total, share }));
for (const c of coverage) console.log(`[triage] ${d.ticket}  existing coverage: ${coverageLine(c)}`);
const { ask, taken } = triageCalls(d);
d.unknowns = ask;
d.decided = taken;
d.already_met = (Array.isArray(d.already_met) ? d.already_met : []).map(String).filter((s) => s.trim());
d.verify_only = d.verify_only === true && d.already_met.length > 0;
d.drafted_criteria = Array.isArray(d.drafted_criteria) ? d.drafted_criteria.map((c) => String(c ?? '').trim()).filter(Boolean) : null;
const { SIZES } = await import(pathToFileURL(join(bin, 'desk-q-eta.mjs')).href);
d.sized = SIZES.includes(String(d.sized ?? '').trim().toUpperCase()) ? String(d.sized).trim().toUpperCase() : null;
writeFileSync(out, `${JSON.stringify(d, null, 2)}\n`);
if (taken.length) console.log(`[triage] ${d.ticket}  took ${taken.length} call(s) on their recommendation`);
CALLS_END
# The earlier triage's open items this pass left out come back, unless it named each in
# `dropped_earlier` with the ticket text that settles it; every one dropped is said.
# An answer saved while this pass ran settles them too.
node --input-type=module - "$OUT" "$OPEN" "$STATE/briefings/$TICKET.md" "$TRIAGE_START" "$DESK_RUN_BIN" "$INPUTS_HASH" <<'CARRY_END' || { echo "FAIL: $TICKET triage record's earlier questions could not be carried" >&2; exit 1; }
import fs from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [out, open, brief, start, bin, hash] = process.argv.slice(2);
const { answerEntriesSince } = await import(pathToFileURL(join(bin, 'handoff.mjs')).href);
const d = JSON.parse(fs.readFileSync(out, 'utf8'));
const o = JSON.parse(open);
if (o.unknowns.length && fs.existsSync(brief) && answerEntriesSince(fs.readFileSync(brief, 'utf8'), start).length) {
  o.answered = o.unknowns.length;
  o.unknowns = [];
}
const t = (s) => String(s ?? '').trim();
const why = new Map((Array.isArray(d.dropped_earlier) ? d.dropped_earlier : [])
  .filter((x) => x && t(x.item) && t(x.why)).map((x) => [t(x.item), t(x.why)]));
// A reserved unknown is asked as "<question> (recommended: <option>)" (decisions.mjs triageCalls),
// while a drop or this pass's taken call on it may hold the bare question.
const asks = (u, q) => u === q || u.startsWith(`${q} (recommended: `);
const whyOf = (u) => why.get(u) ?? [...why].find(([q]) => asks(u, q))?.[1];
d.ben_steps = Array.isArray(d.ben_steps) ? d.ben_steps : [];
const said = [];
const dropped = [];
let unknowns = 0;
let steps = 0;
for (const u of o.unknowns) {
  if (d.unknowns.some((x) => t(x) === u)) continue;
  const w = whyOf(u);
  if (w) { dropped.push({ item: u, kind: 'unknown', why: w }); continue; }
  d.unknowns.push(u);
  d.decided = d.decided.filter((c) => !asks(u, c.question));
  unknowns += 1;
}
for (const s of o.ben_steps) {
  if (d.ben_steps.some((x) => t(x.step) === s.step)) continue;
  if (why.has(s.step)) { dropped.push({ item: s.step, kind: 'person step', why: why.get(s.step) }); continue; }
  d.ben_steps.push(s);
  steps += 1;
}
if (dropped.length) d.dropped_earlier = dropped;
else delete d.dropped_earlier;
// When this triage started reading answers: one after it settles its unknowns at the next re-triage,
// whatever rewrites the file in between (ticket-facts.mjs refreshes its blockers and epic).
d.triaged_at = start;
// What it was triaged on (triage-inputs.mjs), the model's own value never kept: the next admission runs
// no triage while it is unchanged. One whose ticket could not be read has none, so it is triaged again.
if (hash) d.inputs_hash = hash;
else delete d.inputs_hash;
if (unknowns || steps) said.push(`carried ${unknowns} earlier unknown(s) and ${steps} earlier person step(s) this pass left out`);
for (const x of dropped) said.push(`dropped earlier ${x.kind} "${x.item}": ${x.why}`);
if (o.answered) said.push(`${o.answered} earlier unknown(s) not carried: answered since`);
fs.writeFileSync(out, `${JSON.stringify(d, null, 2)}\n`);
for (const l of said) console.log(`[triage] ${d.ticket}  ${l}`);
CARRY_END
# A branch the worker could never push is refused, and the record goes with it, so the ticket is
# triaged again rather than queued on that branch.
BRANCH=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).branch)' "$OUT")
if ! WHY=$(node "$DESK_ENV_CLI" branch-check "$BRANCH" 2>&1); then
  rm -f "$OUT"
  echo "FAIL: $TICKET triage record is malformed: ${WHY#desk: }. Triage it again." >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Lane challenge. Only C and D get one, because only they are terminal: an
# over-escalated ticket parks at plan-batch and does no work at all until
# the user reads a question, so a wrong C/D costs a whole batch cycle while a
# wrong A costs the worker one demotion. Bounded by construction — it fires on
# the minority of tickets, reuses the read-only settings, and can only ever
# downgrade. One whose code reads failed is INCONCLUSIVE, never a confirm:
# plan-batch then shows the lane as unchecked. Set AUTOPILOT_SKIP_CHALLENGE=1
# to turn it off.
# ---------------------------------------------------------------------------
CHAL="$STATE/triage/$TICKET.challenge.json"
rm -f "$CHAL"
# A hard lane rule sets the lane in code at `on` (apply_hard_lane), and the challenge, which could only
# argue it down, does not run.
HARD_LANE=0
if [ "$RULES_MODE" = on ] && apply_hard_lane; then HARD_LANE=1; fi
LANE=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).lane)' "$OUT")

if [ "$HARD_LANE" = 0 ] && [ -z "${AUTOPILOT_SKIP_CHALLENGE:-}" ] && { [ "$LANE" = "C" ] || [ "$LANE" = "D" ]; }; then
  read -r -d '' CHALLENGE_PROMPT <<CHALLENGE_END || true
A first triage pass put ticket $TICKET in lane $LANE, which means it will be parked and
worked by hand rather than run. Your job is to check that call before it costs a batch cycle.
Read-only: change nothing.

Read $STATE/triage/$TICKET.json for the first pass's reasoning, read $ROUTING, and read enough of
the code to judge it yourself. You are in $MAIN: run plain \`git <subcommand>\` (its -C option and
fetching are both refused), and read code as it is on $BASE
(\`git show $BASE:<path>\`, \`git grep -n <pattern> $BASE -- <path>\`).

**Confirm unless you can name the specific C or D trigger that does not in fact fire.** Doubt about
a judgement you could check means confirm. You are looking for clear over-escalation, not an
argument — the routing file's own rule is that ties break toward the cheaper lane and then the doubt
gets stated, so a genuine tie is a confirm with the doubt written down.

**A check you could not make is not doubt: it is INCONCLUSIVE.** If a read you needed to judge the
lane failed (a command was denied or errored, a file you had to read could not be opened, a ref did
not resolve) and you found no other way to read the same code, do not confirm on the first pass's own
file references. Answer INCONCLUSIVE, keep the lane, and list each of those reads in
\`failed_reads\`, so the plan shows the lane as unchecked rather than as settled. A search that ran
and found nothing is a result, not a failed read. Any entry in \`failed_reads\` makes the verdict
INCONCLUSIVE, so list only the reads you needed and could not make.

The ones that have actually been got wrong, all toward over-escalation:

- **A design read as lane D on its own** (a Figma frame or a Claude Design artifact). UI tickets
  routinely link one. The question is whether the design specifies something new to build, not
  whether a design exists.
- **An unanswered question read as complexity.** Missing information belongs in \`unknowns\`. Judge
  the lane as if every unknown were already answered.
- **An L or XL size judged from the description instead of the code.** The most common
  one. Check the first pass's own \`prior_art\`, and for each thing it counts as "new", look on
  $BASE for an existing pattern to copy (a token helper, an email template, an accept route, a
  repository already writing that relation). If one exists, the work is an extension, not a build
  from nothing, and the size signal probably does not fire. Where the ticket itself defines
  sequenced, independently-mergeable stages, size the FIRST stage — the batch runs that.
- **Spanning more than one app or package read as lane C.** It is not a C signal on its own: a ticket
  sized M or smaller (its Size, \`desk-jira get\`'s \`Size\` line where it has one) whose only C
  signal is that goes to A or B, with the packages named in your reason. With no Size,
  spanning packages alone is not spanning layers. The L to expect is UI, API and schema.
  A slice through UI and API with its decision clear is M.
- **Unmerged blockers read as L or XL.** Blockers hold a ticket until they merge;
  they never set its lane. A ticket whose only C signal is its blockers goes to A or B.
- **A step only the user can take read as lane C** (the routing file's list). It is its own blocker
  ticket, and the rest of the ticket keeps its lane: list each one the first pass's \`ben_steps\`
  does not already hold in your \`ben_steps\`.

Lane C stands only on its own signals: a feature sized L or XL (with no size, size the remaining
work, judged from the code, against these meanings of the scale.
L: spans layers, or needs a decision first. XL: not one thing - split it. An item in \`unknowns\` is
judged as answered, so it is not that decision), an intermittent bug, or stated behaviour that looks wrong. A ticket sized L or
XL stays C. A lane C ticket with none of these fails the check: downgrade it to A or B.

A change that adds or edits any file under \`.claude/\` stays C whatever its size: the harness
write-protects \`.claude/\` for a headless worker, so a downgrade only sends it to a worker that parks.

Downgrade to A, B or E when the change is one you could describe file by file right now.

The file-by-file test is evidence for a downgrade, not a precondition for one. Do not apply it to a
ticket parked purely on size: a large-but-mechanical change cannot be listed exhaustively by
definition, so requiring the list there makes the size trigger unfalsifiable and confirms every
time. For that trigger the question is instead whether the work is mechanical and bounded — the same
edit repeated, or an extension of something that exists — in which case downgrade and say so.

${WRITES}$CHAL —no prose, no code fence:

{
  "verdict": "CONFIRM|DOWNGRADE|INCONCLUSIVE",
  "lane": "<the lane you land on: $LANE if CONFIRM or INCONCLUSIVE, else A|B|E>",
  "reason": "<one or two sentences. On DOWNGRADE, name the trigger that does not fire and list the files. On CONFIRM, name the trigger that does, and for each 'new' thing say whether an existing pattern was found. On INCONCLUSIVE, say what you could not check.>",
  "failed_reads": ["<each read you needed that failed, as the command or path and why, e.g. 'git show $BASE:src/x.ts: path not in $BASE'; [] when none did>"],
  "ben_steps": [{"step": "<a step only the user can take that the first pass did not record>", "blocker": "<the proposed blocker ticket's summary: what the user does, and what it unblocks>"}]
}

ben_steps is [] when there is no such step.
CHALLENGE_END

  cd "$MAIN"
  CALLS=$((CALLS + 1))
  desk_timeout 420 node "$DESK_RUN_BIN/claude-policy.mjs" -p "$CHALLENGE_PROMPT" \
    --setting-sources "" --strict-mcp-config \
    ${DESK_TOOL_ARGS[@]+"${DESK_TOOL_ARGS[@]}"} \
    --settings "$SETTINGS" \
    --permission-mode dontAsk \
    --add-dir "$STATE" --add-dir "$DESK_SKILLS_DIR" \
    --max-budget-usd "${AUTOPILOT_CHALLENGE_BUDGET_USD:-2}" \
    --output-format stream-json --verbose >> "$LOG" 2>&1 < /dev/null || true

  # A challenge cut off by a usage limit has not checked the lane: the record goes, so the ticket is
  # triaged again once the limit lifts.
  if [ ! -f "$CHAL" ] && at_limit; then rm -f "$OUT"; exit 3; fi

  # Merge defensively. A missing, malformed or upgrading challenge leaves the
  # first pass's lane exactly as it was — the record must survive a failed
  # challenge unchanged.
  node - "$OUT" "$CHAL" <<'MERGE_END'
const fs = require('fs');
const [out, chal] = process.argv.slice(2);
const d = JSON.parse(fs.readFileSync(out, 'utf8'));
if (!fs.existsSync(chal)) {
  d.lane_challenge = { verdict: 'UNAVAILABLE', reason: 'the challenge pass produced no record; first-pass lane kept' };
} else {
  let c = null;
  try { c = JSON.parse(fs.readFileSync(chal, 'utf8')); }
  catch (e) { d.lane_challenge = { verdict: 'UNAVAILABLE', reason: `unreadable challenge record (${e.message}); first-pass lane kept` }; }
  if (c) {
    const reason = String(c.reason ?? '').trim();
    // A person-only step the challenge found joins the record whatever the verdict: it is not a lane
    // signal, and a downgrade on it must not drop it. Malformed entries are ignored.
    const have = new Set((d.ben_steps ?? []).map((s) => s.step.trim()));
    const found = (Array.isArray(c.ben_steps) ? c.ben_steps : [])
      .filter((s) => s && typeof s.step === 'string' && s.step.trim() && typeof s.blocker === 'string' && s.blocker.trim())
      .filter((s) => !have.has(s.step.trim()) && have.add(s.step.trim()))
      .map((s) => ({ step: s.step.trim(), blocker: s.blocker.trim() }));
    if (found.length) d.ben_steps = [...(d.ben_steps ?? []), ...found];
    // A challenge that could not read the code has not checked the lane, whatever verdict it wrote:
    // any failed read makes it INCONCLUSIVE, and the first-pass lane stays, marked unchecked.
    const failedReads = (Array.isArray(c.failed_reads) ? c.failed_reads : []).map((x) => String(x).trim()).filter(Boolean);
    if (c.verdict === 'INCONCLUSIVE' || failedReads.length) {
      d.lane_challenge = { verdict: 'INCONCLUSIVE', reason, failed_reads: failedReads };
    } else if (c.verdict === 'DOWNGRADE' && ['A', 'B', 'E'].includes(c.lane)) {
      d.lane_original = d.lane;
      d.lane = c.lane;
      d.lane_reason = `downgraded from ${d.lane_original} at challenge: ${reason}`;
      d.lane_challenge = { verdict: 'DOWNGRADE', reason };
    } else if (c.verdict === 'CONFIRM') {
      d.lane_challenge = { verdict: 'CONFIRM', reason };
    } else {
      d.lane_challenge = { verdict: 'UNAVAILABLE', reason: `challenge returned ${JSON.stringify(c.verdict)}/${JSON.stringify(c.lane)}; first-pass lane kept` };
    }
  }
}
fs.writeFileSync(out, JSON.stringify(d, null, 2));
const ch = d.lane_challenge ?? {};
console.log(d.lane_original
  ? `[challenge] ${d.ticket}  lane ${d.lane_original} -> ${d.lane}  ${(ch.reason ?? '').slice(0, 100)}` // cut-ok: printed, not saved
  : `[challenge] ${d.ticket}  lane ${d.lane} ${ch.verdict ?? ''}`);
MERGE_END
fi

# A change writing under .claude/ is lane C whatever either pass said: the harness write-protects it
# for a headless worker, and no grant unlocks it, so a worker given it only parks.
node - "$OUT" <<'CLAUDE_DIR_END'
const fs = require('fs');
const out = process.argv[2];
const d = JSON.parse(fs.readFileSync(out, 'utf8'));
const WHY = 'the harness write-protects .claude/ for workers';
const hit = (d.files_in_scope ?? []).map(String).filter((p) => /(?:^|\/)\.claude(?:\/|$)/.test(p));
let changed = false;
if (hit.length && !(d.lane === 'C' && String(d.lane_reason ?? '').startsWith(WHY))) {
  const was = d.lane !== 'C' ? `; lane ${d.lane} before this rule` : d.lane_reason ? `; ${d.lane_reason}` : '';
  d.lane = 'C';
  if (d.lane_original === 'C') delete d.lane_original;
  d.lane_reason = `${WHY}, so only an interactive desk-ticket session can write ${hit.join(', ')}${was}`;
  changed = true;
}
// The rule settles the lane, so a downgrade, an unchecked or a missing challenge must not leave this C
// reading as unreviewed: plan-batch and desk-q would invite a re-lane to A, back to a worker that parks.
if (hit.length && d.lane_challenge?.verdict !== 'CONFIRM') {
  d.lane_challenge = { verdict: 'CONFIRM', reason: `${WHY}: lane C set by rule, not by the challenge` };
  changed = true;
}
if (changed) {
  fs.writeFileSync(out, JSON.stringify(d, null, 2));
  console.log(`[triage] ${d.ticket}  lane C: writes under .claude/`);
}
CLAUDE_DIR_END

# Jira facts plan-batch needs (Blocks links, size, the lint findings), read deterministically rather
# than taken from the model: a read failure is recorded as facts_error, which plan-batch turns into a
# question.
node "$DESK_RUN_BIN/ticket-facts.mjs" "$TICKET" \
  || { echo "FAIL: could not record $TICKET's Jira facts in $OUT" >&2; exit 1; }

# Every open blocker those facts list needs a call in blocker_needs (the values were checked above). A
# record missing one is refused, and goes, so the ticket is triaged again rather than admitted on a guess.
if ! WHY=$(node --input-type=module - "$OUT" "$DESK_RUN_BIN" 2>&1 <<'NEEDS_END'
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [out, bin] = process.argv.slice(2);
const { uncalledBlockers } = await import(pathToFileURL(join(bin, 'batch-state.mjs')).href);
const missing = uncalledBlockers(JSON.parse(readFileSync(out, 'utf8')));
if (missing.length) { console.log(`blocker_needs has no call for open blocker${missing.length === 1 ? '' : 's'} ${missing.join(', ')}`); process.exit(1); }
NEEDS_END
); then
  rm -f "$OUT"
  echo "FAIL: $TICKET triage record is malformed: ${WHY}. Triage it again." >&2
  exit 1
fi

drop_snapshot_asks

# The §4 Merge holds the planned files fall under, read from the config rather than judged by the model:
# each one that leaves the merge to a person goes in merge_holds, so the plan says the PR will need the
# person's merge and names the path. With no diff to read, a `#<key>` hold on a planned file holds.
# Only this repo's files are matched (desk-env scopeEntry): an entry prefixed `<other repo>: ` is not
# under this repo's holds, and one prefixed with this repo's name is matched without it.
node --input-type=module - "$OUT" "$DESK_RUN_BIN" <<'HOLDS_END' || { echo "FAIL: $TICKET triage record's merge holds could not be read" >&2; exit 1; }
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [out, bin] = process.argv.slice(2);
const E = await import(pathToFileURL(join(bin, 'desk-env.mjs')).href);
const { matchHolds, personHolds, parseHolds, routinePerm } = await import(pathToFileURL(join(bin, 'gate.mjs')).href);
const d = JSON.parse(readFileSync(out, 'utf8'));
const files = (Array.isArray(d.files_in_scope) ? d.files_in_scope : []).map((f) => E.scopeEntry(f).path).filter(Boolean);
const held = personHolds(matchHolds(files, parseHolds(E.configValues('merge-holds'))), routinePerm(E)).map(({ glob, why, files: f }) => ({ glob, why, files: f }));
if (held.length) d.merge_holds = held;
else if (!('merge_holds' in d)) process.exit(0);
else delete d.merge_holds;
writeFileSync(out, `${JSON.stringify(d, null, 2)}\n`);
if (held.length) console.log(`[triage] ${d.ticket}  needs a person's merge: ${held.flatMap((h) => h.files).join(', ')}`);
HOLDS_END

record_calls || { echo "FAIL: could not record $TICKET's model calls in $OUT" >&2; exit 1; }
node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(`[triage] ${d.ticket}  lane ${d.lane}  ${(d.files_in_scope??[]).length} files  ${(d.unknowns??[]).length} unknowns`)' "$OUT"
rm -f "$EARLIER"
