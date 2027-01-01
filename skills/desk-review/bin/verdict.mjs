#!/usr/bin/env node
// The opening lines of every posted desk-review: the review marker, the verdict marker, the heading,
// from round 2 (and on a round 1 that carries) the carried marker, the accepted marker when a gap is
// accepted, and then the method marker. They are computed from the run's finder and refuter results,
// never written by hand, because a required check reads the verdict
// marker and a hand count is how a review reads clean when it is not. The marker is a contract with
// every gate that reads it: it changes only with a version bump. The carried count and the method
// are lines of their own, after the heading, because a gate copy committed before them matches the
// verdict line exactly and would read any extra field there as no verdict at all.
//
//   node verdict.mjs <results.json>            prints the lines; exit 2 refuses the results
//   node verdict.mjs --carried <results.json>  prints the PR body's carried-findings section, if any
//   node verdict.mjs --method <results.json>   prints the PR body's line on how the review ran
//   node verdict.mjs --accepted <results.json> prints the review body's accepted-gaps section, if any
//   node verdict.mjs --reverdict [mode] <results.json>
//                                              any of the above on a round's saved results, for an
//                                              accepted re-verdict: a round saved before desk-codex
//                                              named subscriptions renders without one
//   node verdict.mjs --post-merge <results.json> prints the review body's after-the-merge section, if any
//   node verdict.mjs --settled <results.json>  prints the review body's settled-by-Decisions section, if any
//   node verdict.mjs --findings <results.json> --reviewer <self|pr>
//                                              prints the round's AUTOPILOT_FINDINGS line, once its
//                                              fixes are in, for the pass to record (desk/bin/findings.mjs),
//                                              with the fingerprint desk/bin/review-fingerprint.mjs wrote
//                                              beside the results file, if it did
//   node verdict.mjs --check <body.md> <head>  exit 0 when the repo's review gate (its own
//                                              scripts/desk/review-gate.mjs, else desk's) reads the
//                                              body's verdict at that full head SHA; 1 naming why not
//   node verdict.mjs --anchors <results.json> <head>
//                                              before Phase 4's refuter calls: marks each finding whose
//                                              file:line does not exist at head REJECTED, "anchor":
//                                              "missing", rewrites the file and prints one line for each
//
// results.json, written by the reviewer once every finder and refuter has answered:
//
//   { "sha": "<full reviewed SHA>", "round": 1, "gaps": 0, "skipped_files": 0,
//     "seats": [ { "role": "correctness", "vendor": "claude", "status": "ran" },
//                { "role": "codex", "vendor": "codex", "status": "ran" } ],
//     "findings": [ { "id": "F1", "seat": "correctness", "severity": "P1", "where": "src/a.ts:12",
//                     "result": "CONFIRMED", "refuted_by": "codex", "deferred": false },
//                   { "id": "C1", "seat": "codex", "severity": "P2", "result": "REJECTED", "refuted_by": "claude" } ] }
//
// A seat whose named agent was not available, and whose brief a general-purpose agent ran instead,
// is "fallback": true; so is a named seat (NAMED_SEATS) whose "agent" is general-purpose, flag or
// not. The heading and the method marker count them. A seat routed to general-purpose by design
// (simplicity, domain) is not a fallback, so naming that agent alone never counts.
//
// From round 2 the finders read only the fix range, the commits since the previous round, so the
// results carry "since": the full SHA that round reviewed. Only then may a P2 be "carried": true,
// left for the PR body or a follow-up ticket instead of blocking. P0 and P1 always block. On round 1
// a P2 is carried only when it was split to a follow-up ticket already filed for it, which its
// "follow_up" names: with no round 2 to run when nothing else needs a fix, it would block for good.
// The one other round 1 that may carry is the first review after a recorded conflict repair on a PR that
// had reviewed clean, where confirmed P2s are all it found. The command checks that in desk's own records
// (desk/bin/conflict-carry.mjs), never in this file, and refuses the carry where they do not show it.
//
// A requirement gap the person accepted is not open: it leaves "gaps" and is listed in "accepted",
// each with who accepted it, when, and the PR comment or review that records it:
//
//   "accepted": [ { "gap": "AC3", "by": "<GitHub login>", "at": "2026-10-29",
//                   "url": "https://github.com/<owner>/<repo>/pull/<n>#issuecomment-<id>" } ]
//
// Only a requirement gap can be accepted; a P0 or P1 is never. The count goes on a line of its own
// after the heading, as the carried count does, so every gate reads gaps=0 and nothing new.
//
// A criterion a dated entry in the ticket's Decisions section settles (it names the criterion, the
// evidence and who decided) is met, or met as the entry amends it: it is never a gap, and is listed in
// "settled", quoting the entry as the ticket holds it (`<yyyy-mm-dd> <who>: <what>`, settlingEntry):
//
//   "settled": [ { "gap": "AC3", "entry": "2026-11-26 ben: AC3 measured at 212 lines on the 2026-11-26 window, under 300" } ]
//
// It never changes a count: the verdict cites the entry in its own section (--settled).
//
// A criterion only a live system can check (a production run, a staging call, playback on a device)
// is not open either: it leaves "gaps" and is listed in "post_merge", each naming what it needs and
// the step that checks it once the PR has merged:
//
//   "post_merge": [ { "gap": "AC7", "needs": "production", "step": "fill in the switch date at the production relay run" } ]
//
// `needs` is one of POST_MERGE_NEEDS: anything a test, a local run or a preview can check before the
// merge is a gap, and refused here. The items go on a marker line of their own after the accepted line,
// as JSON, for the autopilot pass to keep as follow-on steps once the PR merges (pass.mjs). Like the
// accepted line it never decides clean.
//
// A gap on a criterion about every instance of something lists its places in "places", apart from the
// gap's own text: the search the seat used and each place it found the diff misses:
//
//   "places": [ { "gap": "AC2", "search": "git grep -n 'gh api' <TIP> -- desk/bin", "places": ["desk/bin/pass.mjs:88"] } ]
//
// They go on a marker line of their own, after the checks line, for the autopilot pass to quote in the
// fix worker's brief (desk/bin/fix-tries.mjs reviewPlaces). They change no count and never decide clean.
//
// A finding whose cited file, or line, does not exist at the reviewed head cannot be right, so it is
// rejected before any refuter call (checkAnchors): "result": "REJECTED", "anchor": "missing" and no
// refuted_by, the one REJECTED finding without one. The heading counts them, and nothing else does.
//
// A finding the reviewer fixed once the round was read is "fixed": true, set after the fix commits and
// before --findings runs. It never changes the counts: they attest the reviewed SHA, fixed or not. Only
// a counted finding can be fixed, never a carried, deferred, rejected or premise one.
//
// Each counted finding carries how a later fix try proves it fixed without a model reading it again:
// a "check", or "semantic": true where no check can settle it. A check is one of
//
//   { "test": "<command running the test that fails while the finding stands>" }
//   { "command": "<command that exits 0 only once the finding is fixed>" }
//   { "file": "<repo path>", "absent": "<text the finding's code holds>" }   (or "present": "<text a fix adds>")
//
// A finding with neither is read as semantic. They go on a marker line of their own, near the
// opening lines' end, as JSON, for the autopilot pass to save on the fix try's record
// (desk/bin/fix-tries.mjs reviewChecks). A later round's finding settled by running its saved check
// (fix-tries.mjs --verify) and still failing is "checked": true, CONFIRMED by its check with no
// refuter, so no refuted_by. Like the post-merge line, the checks line never decides clean.
//
// "rests_on", when given, lists the repo-relative paths the seats read and the changed files, and from
// round 2 the previous round's list too, since a fix-range round reads only part of what its verdict
// attests. A list that cannot be whole is left out. It goes on a line of its own after the method
// marker, for the autopilot pass to carry the verdict past a rebase or a base merge only while none of
// them changed (desk/bin/undraft.mjs restsOnCarries). It never decides clean.
//
// "targeted", on a round the autopilot pass narrowed after a base move (references/targeted.md),
// records what it re-read and what it carried: { "from": "<full SHA of the clean review it carries>",
// "range": "<base range>", "files": [the base's changed files], "users": [the PR's files using them] }.
// Its `since` is `from`. It goes on a marker line and a visible line after the rests-on line, and
// never decides clean: the counts are this round's, at this head.
//
// "range", from round 2 on a round that is not targeted, is what review-range.mjs printed for its
// `since`: { "kind": "fix" | "rebase" | "merge" | "whole", "why": "<one line>" }. The heading names the
// kind and a visible line after the markers gives the why, so a reader tells a narrowed round from
// one that read the whole branch. It never decides clean.
//
// A seat the rereview-seats lever dropped that ran in shadow on a sampled round (desk-env seats) is
// "status": "shadow". Its findings are refuted and kept here, never counted, never posted and never a
// DUPLICATE's target from a counted seat. Of its P0s and P1s confirmed, those no other seat's finding
// (not REJECTED) cites in the same file within SHADOW_NEAR lines are the arm's misses: --findings adds
// both counts, for the levers evaluation (desk/bin/levers-evaluate.mjs shadowSignal).
//
// "comparison", from round 2 on a round that ran the whole routed panel, is what `desk-env seats` printed:
// { "kept": [the smaller panel's seats], "left_out": [the rest] }. It changes no count, no verdict and
// nothing posted: --findings adds what a smaller panel would have missed (compare, below).
//
// "light" is what `desk-env light-seats` printed on a round of the finder-model lever's sonnet-light value:
// { "seats": [the reviewers it moved, of LIGHT_ROLES], "both": true | false }. Each such seat names the
// "model" it ran on. With "both", each reviewer is two seats, `<role>-opus` and `<role>-sonnet`, and one that
// is missing or died is partial coverage. Both runs' findings count, a duplicate once, as any seat's do.
// --findings adds each P0 and P1 the Opus run confirmed that its Sonnet run did not (lightRuns, below),
// which ends the trial (desk/bin/levers-trips.mjs).
//
// The rules, each a false clean otherwise:
//   - every count is computed here; a count the caller leaves out is refused, never read as zero;
//   - a CONFIRMED or UNREFUTED finding is outstanding, and counts in its p field;
//   - a DUPLICATE names the finding it merged into, and still counts unless that one is counted at
//     the same severity or higher;
//   - a seat that was dispatched and died (no usable answer after a retry) is partial coverage, so
//     it counts in `partial` beside the files the oversized cap skipped;
//   - vendor=codex-cross only when codex read the diff cold on this run and every finding was
//     refuted by the other vendor: codex's by Claude, Claude's by codex;
//   - a carried finding is an outstanding P2 on round 2 or later, or on round 1 naming its follow-up
//     ticket or after a conflict repair with nothing else outstanding, never deferred, with a file:line;
//     it counts in `carried`, not in p2, and an unrefuted one still counts in unrefuted;
//   - an accepted gap names its criterion, who accepted it, when, and the PR comment or review that
//     records it, once each: one without all four is refused, never counted out of gaps;
//   - a post-merge criterion names its criterion, a live-only need (or its ops or person type) and its step, once, and is not also
//     accepted: one a test could check before the merge is refused, never counted out of gaps;
//   - a settled criterion quotes a dated Decisions entry that names it, who decided and the evidence,
//     once, and is neither accepted nor left for after the merge.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// What desk/bin/<name> exports: this source tree's, else desk's installed copy, else nothing.
async function deskModule(name) {
  const home = process.env.DESK_HOME || `${process.env.HOME}/.claude/desk`
  const here = fileURLToPath(new URL(`../../../desk/bin/${name}`, import.meta.url))
  const file = [here, `${home}/bin/${name}`].find((p) => existsSync(p))
  try { return file ? await import(pathToFileURL(file).href) : {} } catch { return {} }
}
// The endpoint providers, OpenCode Go alone where desk is not here.
const ENDPOINTS = (await deskModule('endpoint-subscriptions.mjs')).ENDPOINTS ?? [{ kind: 'opencode-go', label: 'OpenCode Go' }]

export const CLEAN = 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'
// The round from which the finders read only the fix range and a P2 may be carried.
const FIX_RANGE_ROUND = 2
const TOP = ['sha', 'round', 'since', 'range', 'gaps', 'accepted', 'post_merge', 'settled', 'places', 'skipped_files', 'seats', 'findings', 'rests_on', 'targeted', 'codex', 'comparison', 'light']
const COMPARISON = ['kept', 'left_out']
const LIGHT = ['seats', 'both']
// The reviewers the sonnet-light value moves, none where desk is not here to move one, and the reviewer a
// seat is a run of: itself, but for one of a reviewer's two runs.
const LIGHT_ROLES = Object.keys((await deskModule('light-seats.mjs')).LIGHT_SEATS ?? {})
const LIGHT_RUN = new RegExp(`^(${LIGHT_ROLES.join('|')})-(opus|sonnet)$`)
export const reviewerOf = (role) => LIGHT_RUN.exec(role)?.[1] ?? role
// The longest title a miss carries on the findings line, which a worker repeats.
const MISS_TITLE_MAX = 160
const TARGETED = ['from', 'range', 'files', 'users']
// The ranges review-range.mjs reads a round over; its "empty" is a stated stop, never a verdict.
const RANGE_KINDS = ['fix', 'rebase', 'merge', 'whole']
const RANGE_WHY_MAX = 300
const REPO_PATH = (p) => typeof p === 'string' && !!p && !/[\r\n]/.test(p) && !p.startsWith('/')
// With the codex lever on, the model and effort each codex role ran at, as `desk-codex settings` prints them.
const CODEX_ROLES = ['finder', 'refuter']
const CODEX_FAULT_MAX = 400
const CODEX_RUN = /^[A-Za-z0-9][A-Za-z0-9._-]*:[a-z]+$/
// The model a codex role's calls ran, as `desk-codex: ran <model> at <effort>` names it.
const CODEX_MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
// With more than one Codex login, the logins the calls ran on, as `desk-codex: on Codex login <name>` names them.
// A found login is named after its folder, so a name is any text on one line with no edge spaces.
const codexLogins = (s) => typeof s === 'string' && s.split(', ').every((n) => n && n === n.trim() && !/[\u0000-\u001f]/.test(n))
// The subscription the review's codex calls ran on, as `desk-codex: on subscription <label>` names it:
// its number, kind and plan (`#4 Codex Pro`, or `#4 Codex (plan unknown)`), an endpoint provider's kind
// by its label (`#7 OpenCode Go Plus`).
const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const SUBSCRIPTION = new RegExp(`^#\\d+ (${['Claude', 'Codex', ...ENDPOINTS.map((r) => escaped(r.label))].join('|')}) [^\\s\\u0000-\\u001f](?:[^\\u0000-\\u001f]*[^\\s\\u0000-\\u001f])?$`)
const ACCEPTED = ['gap', 'by', 'at', 'url']
// The record of an acceptance: a comment or a review on a pull request, linked by its anchor.
const ACCEPT_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+#(?:issuecomment-\d+|pullrequestreview-\d+|discussion_r\d+)$/
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/
const POST_MERGE = ['gap', 'needs', 'step']
const SETTLED = ['gap', 'entry']
const PLACES = ['gap', 'search', 'places']
// A ticket's Decisions entry as desk-jira's template writes it, bullet dropped: date, who, then what.
// A time in parentheses in the who part, as `ben (14:32)`, belongs to it, colon and all.
const DECISION_ENTRY = /^(\d{4}-\d{2}-\d{2})\s+((?:\([^()\r\n]*\d:\d[^()\r\n]*\)|[^:\r\n])+(?<=\S))\s*:\s*(.+)$/
// A criterion's label, as the ticket numbers it: AC3, DoD2.
const CRITERION = /\b(?:AC|DoD)\s?\d+\b/gi
const label = (s) => String(s).replace(/\s+/g, '').toUpperCase()

// A Decisions entry (`<yyyy-mm-dd> <who>: <what>`, a leading `*` or `-` allowed) read as settling the
// criterion `gap` (AC3, DoD2): { date, who, criterion }, or null. It settles it only when it is dated,
// names who decided, names that criterion, and says more than the label: the evidence or the ruling. One
// naming several criteria settles each it names. The desk pass's own entry (`<date> desk pass: issue
// #<n> changed …`) reports criteria changed on the issue, and settles none.
export function settlingEntry(entry, gap) {
  const m = DECISION_ENTRY.exec(String(entry ?? '').trim().replace(/^[-*]\s+/, ''))
  if (!m || /^desk pass$/i.test(m[2].trim())) return null
  const [, date, who, what] = m
  const criterion = label(gap ?? '')
  if (!criterion || !(what.match(CRITERION) ?? []).map(label).includes(criterion)) return null
  const said = what.replace(CRITERION, ' ').replace(/[\s:;,.()"'`—–-]+/g, ' ').trim()
  return said ? { date, who: who.trim(), criterion } : null
}
// What only exists once the PR has merged: the production system, a shared staging one, a deployed
// build, a physical device, or a third party's live service. A unit, integration or local check is none.
// `ops` and `person` are the ticket's own type on a criterion (`AC<n> (ops):`, `AC<n> (person):`):
// a step only an operator or a person can take, whatever it checks.
const POST_MERGE_NEEDS = ['production', 'staging', 'deployed', 'device', 'third-party', 'ops', 'person']
const POST_MERGE_STEP_MAX = 300
const SEAT = ['role', 'agent', 'vendor', 'status', 'reason', 'note', 'fallback', 'files_read', 'routed', 'model']
const SEAT_STATUSES = ['ran', 'died', 'shadow']
// A shadow finding and another seat's in the same file this many lines apart or fewer are one finding,
// as desk/bin/shadow-review.mjs LINE_NEAR matches a local review's against a cloud one's.
const SHADOW_NEAR = 3
const FINDING = ['id', 'seat', 'severity', 'where', 'title', 'result', 'refuted_by', 'duplicate_of', 'deferred', 'carried', 'fixed', 'follow_up', 'anchor', 'check', 'semantic', 'checked']
const ONE_LINE = (s) => typeof s === 'string' && !!s.trim() && !/[\r\n]/.test(s)
// Why a finding's check is malformed, or null: one command (test or command), or one text assertion on
// a repo file (present or absent), each on one line.
export function checkFault(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return 'check must be an object'
  const keys = Object.keys(c).sort().join(',')
  if (keys === 'test' || keys === 'command') return ONE_LINE(c[keys]) ? null : `check.${keys} is one command on one line`
  if (keys === 'absent,file' || keys === 'file,present') {
    if (!REPO_PATH(c.file) || c.file.split('/').includes('..')) return 'check.file is a repo-relative path on one line, with no ..'
    const k = keys.includes('absent') ? 'absent' : 'present'
    return ONE_LINE(c[k]) ? null : `check.${k} is the text, on one line`
  }
  return `check is { test }, { command }, or { file, absent } or { file, present } (${JSON.stringify(Object.keys(c))})`
}
// The anchor check's one mark: the cited file or line is not there at head.
const ANCHOR_MISSING = 'missing'
// A follow-up ticket's key, as a tracker key is written: ABC-123.
const FOLLOW_UP = /^[A-Z][A-Z0-9_]*-\d+$/
const SEVERITIES = ['P0', 'P1', 'P2', 'PREMISE']
const RESULTS = ['CONFIRMED', 'REJECTED', 'DUPLICATE', 'UNREFUTED']
// The vendors a seat or a refuter can be: the codex seat is the reviews subscription's kind, so a
// review on a Claude login or an endpoint provider's subscription records claude or that provider's
// kind (opencode-go) there.
export const VENDORS = ['claude', 'codex', ...ENDPOINTS.map((r) => r.kind)]

// The seats that have a named agent. One that ran as general-purpose is a fallback even without the
// flag, and the heading names it, so a fleet that became one model checking itself never reads as a full run.
const NAMED_SEATS = ['correctness', 'security', 'api', 'tests', 'infra', 'frontend', 'requirements']

// A round's saved results re-rendered for an accepted re-verdict (fix-tries.mjs acceptedReverdict,
// `--reverdict`): marked in memory only, so the file's own keys stay as the round wrote them.
const SAVED_ROUND = Symbol('saved round')
export const savedRound = (r) => (r && typeof r === 'object' ? { ...r, [SAVED_ROUND]: true } : r)

// conflict-carry.mjs's answer on a round 1 that carries a P2 with no follow-up ticket: { from }, the clean
// head the conflict repair started from, or { why }, why it is no such round. Marked in memory only, so
// nothing the results file says can stand for it.
const AFTER_CONFLICT = Symbol('after a conflict')
export const afterConflict = (r, answer) => ({ ...r, [AFTER_CONFLICT]: answer })
const needsConflictRecord = (r) => r?.round === 1 && Array.isArray(r.findings) && r.findings.some((f) => f?.carried === true && f.follow_up == null)
// That answer for the checkout this runs in, from this source tree's desk/bin, else desk's installed copy.
function conflictRecord(sha) {
  const home = process.env.DESK_HOME || `${process.env.HOME}/.claude/desk`
  const script = [fileURLToPath(new URL('../../../desk/bin/conflict-carry.mjs', import.meta.url)), `${home}/bin/conflict-carry.mjs`].find((p) => existsSync(p))
  if (!script) return { why: "desk's conflict-carry.mjs is not installed" }
  const p = spawnSync(process.execPath, [script, String(sha)], { encoding: 'utf8', timeout: 60_000 })
  try { return JSON.parse(p.stdout) } catch { return { why: "desk's conflict record could not be read" } }
}

export class VerdictError extends Error {}
const no = (m) => { throw new VerdictError(m) }

const keysOf = (o, known, what) => {
  if (!o || typeof o !== 'object' || Array.isArray(o)) no(`${what} must be an object`)
  for (const k of Object.keys(o)) if (!known.includes(k)) no(`unknown field ${what}.${k}`)
}
const count = (v, name) => {
  if (v == null) no(`${name} is required (0 when there are none)`)
  if (!Number.isInteger(v) || v < 0) no(`${name} must be a whole number`)
  return v
}

// The file and line a finding cites, line null where it names none, or null with no path.
const cite = (w) => { const m = /^([^\s:]+)(?::(\d+))?/.exec(String(w ?? '')); return m ? { path: m[1], line: m[2] == null ? null : Number(m[2]) } : null }

// The finding one stands as: the one it was merged into, or itself.
const rootIn = (byId) => (f) => (f.result === 'DUPLICATE' ? byId.get(f.duplicate_of) : f)
// Each P0 or P1 of a round's `findings`, a merged duplicate with the finding it stands as.
//   -> [{ finding, severity, result, by: [finding] }]: `by` every one raised as a P0 or P1, `severity` the
//      highest of theirs, `finding` the one to describe it by, `result` the refuter's, undefined with none
export function raisedBugs(findings) {
  const root = rootIn(new Map(findings.map((f) => [f.id, f])))
  const raised = new Map()
  for (const f of findings) if (['P0', 'P1'].includes(f.severity)) raised.set(root(f), [...(raised.get(root(f)) ?? []), f])
  return [...raised].map(([merged, by]) => ({ finding: by.includes(merged) ? merged : by[0], severity: by.some((f) => f.severity === 'P0') ? 'P0' : 'P1', result: merged?.result, by }))
}
const sameLine = (a, b) => { const x = cite(a.where), y = cite(b.where); return x?.line != null && x.path === y?.path && x.line === y.line }
// A missed finding as the findings line holds it, `by` saying who raised it and at what severity.
function missOf(f, by) {
  const title = String(f.title ?? '').replace(/\s+/g, ' ').trim().slice(0, MISS_TITLE_MAX)
  return { ...(f.id != null ? { id: String(f.id) } : {}), ...by, ...(f.where ? { where: String(f.where) } : {}), ...(title ? { title } : {}) }
}

// What the smaller panel of a comparison round would have missed, or null on any other round. A miss is a
// P0 or P1 the refuter confirmed that only left-out seats raised as one, a merged duplicate counting as
// raised by its seat too; a kept seat's confirmed P0 or P1 on the same line is the same finding. A kept
// seat's P2 covers nothing: it can be carried where the P0 or P1 would have blocked. `incomplete` says why
// the round cannot be weighed: a seat that died or never ran (but requirements on a targeted round, which
// dispatches none), or a finding with no refuter's answer.
//   -> { left_out: [role], misses: [{ id?, seats: [role], severity, where?, title? }], incomplete: [why] }
function compare(r, seats, byId) {
  const c = r.comparison
  if (c == null) return null
  keysOf(c, COMPARISON, 'comparison')
  if (r.round < FIX_RANGE_ROUND) no(`comparison is for round ${FIX_RANGE_ROUND} on, as desk-env seats prints it`)
  for (const k of COMPARISON) if (!Array.isArray(c[k]) || !c[k].every((s) => typeof s === 'string' && s)) no(`comparison.${k} must list seats, as desk-env seats prints them`)
  const panel = [...c.kept, ...c.left_out]
  if (new Set(panel).size !== panel.length) no('comparison names a seat twice')
  for (const s of seats.values()) {
    if (!panel.includes(reviewerOf(s.role))) no(`seat ${s.role} is in neither comparison.kept nor comparison.left_out: run desk-env seats with every routed seat in --panel`)
    if (s.status === 'shadow') no(`seat ${s.role} ran in shadow, and a comparison round runs every seat`)
  }
  const findings = r.findings.filter((f) => f.severity !== 'PREMISE')
  const root = rootIn(byId)
  const confirmed = (f) => root(f).result === 'CONFIRMED'
  const runs = (p) => [...seats.values()].filter((s) => reviewerOf(s.role) === p)
  const incomplete = [
    ...panel.filter((p) => !(runs(p).length && runs(p).every((s) => s.status === 'ran')) && !(r.targeted && p === 'requirements' && !runs(p).length)).map((p) => `${p} ${runs(p).length ? 'died' : 'did not run'}`),
    ...findings.filter((f) => f.result !== 'REJECTED' && !confirmed(f)).map((f) => `${f.id ?? f.where ?? 'a finding'} was not refuted`),
  ]
  const blocking = raisedBugs(findings).filter((b) => b.result === 'CONFIRMED')
  const leftOut = (f) => c.left_out.includes(reviewerOf(f.seat))
  const kept = blocking.flatMap((b) => b.by).filter((f) => !leftOut(f))
  const onKeptLine = (f) => kept.some((k) => sameLine(f, k))
  const misses = blocking.filter(({ by }) => by.every(leftOut) && !by.some(onKeptLine))
    .map(({ finding, severity, by }) => missOf(finding, { seats: [...new Set(by.map((x) => reviewerOf(x.seat)))], severity }))
  return { left_out: c.left_out, misses, incomplete }
}

// The runs a sonnet-light round (`light`) owes, or null on any other round. A miss is a P0 or P1 the refuter
// confirmed that a reviewer's Opus run raised and its Sonnet run, which finished, did not raise as one: a
// merged duplicate, or a confirmed one on the same line, counts as raised. Another seat raising it covers
// nothing: the trial asks what the Sonnet run would have missed. `absent` names each run not in `seats`.
//   -> { seats: [role], both, misses: [{ role, id?, severity, where?, title? }], absent: [seat] }
function lightRuns(r, seats, byId) {
  const c = r.light
  const pairSeat = [...seats.keys()].find((s) => LIGHT_RUN.test(s))
  if (c == null) {
    if (pairSeat) no(`seat ${pairSeat} is one of a reviewer's two runs, so light is required, as desk-env light-seats prints it`)
    return null
  }
  keysOf(c, LIGHT, 'light')
  if (!Array.isArray(c.seats) || !c.seats.length || new Set(c.seats).size !== c.seats.length || !c.seats.every((s) => LIGHT_ROLES.includes(s))) no(`light.seats lists the reviewers that moved, of ${LIGHT_ROLES.join(', ')}, as desk-env light-seats prints them`)
  if (typeof c.both !== 'boolean') no('light.both must be true or false')
  const owed = c.seats.flatMap((role) => (c.both ? ['opus', 'sonnet'].map((model) => ({ seat: `${role}-${model}`, model })) : [{ seat: role, model: 'sonnet' }]))
  const extra = [...seats.keys()].find((s) => (c.both && c.seats.includes(s)) || (LIGHT_RUN.test(s) && !owed.some((o) => o.seat === s)))
  if (extra) no(`seat ${extra} is not a run light names: this round runs ${owed.map((o) => o.seat).join(', ')}`)
  for (const { seat, model } of owed) {
    const s = seats.get(seat)
    if (s && s.model !== model) no(`seat ${seat} runs on ${model} this round, so its model is "${model}" (${JSON.stringify(s.model ?? null)})`)
    if (s?.status === 'shadow') no(`seat ${seat} is never in shadow: its findings count`)
  }
  const root = rootIn(byId)
  const raised = (seat) => r.findings.filter((f) => f.seat === seat && ['P0', 'P1'].includes(f.severity) && root(f).result === 'CONFIRMED')
  const misses = !c.both ? [] : c.seats.filter((role) => ['opus', 'sonnet'].every((m) => seats.get(`${role}-${m}`)?.status === 'ran')).flatMap((role) => {
    const found = raised(`${role}-sonnet`)
    return raised(`${role}-opus`).filter((f) => !found.some((g) => root(g) === root(f) || sameLine(f, g)))
      .map((f) => missOf(f, { role, severity: f.severity }))
  })
  return { seats: c.seats, both: c.both, misses, absent: owed.filter((o) => !seats.has(o.seat)).map((o) => o.seat) }
}

// The counts, the vendor and the seats that died, from the run's results. Throws VerdictError.
export function tally(r) {
  keysOf(r, TOP, 'results')
  const sha = String(r.sha ?? '')
  if (!/^[0-9a-f]{40}$/.test(sha)) no('sha must be the full 40-character reviewed SHA')
  if (!Number.isInteger(r.round) || r.round < 1) no('round must be a whole number from 1')
  const fixRange = r.round >= FIX_RANGE_ROUND
  if (fixRange) {
    if (!/^[0-9a-f]{40}$/.test(String(r.since ?? ''))) no(`round ${r.round} reads only the fix range: since must be the full SHA the previous round reviewed`)
    if (r.since === sha) no('since is the reviewed SHA itself, so the fix range is empty')
  } else if (r.since != null) no(`since is for round ${FIX_RANGE_ROUND} on; round ${r.round} reads the whole branch`)
  const gaps = count(r.gaps, 'gaps')
  const skipped = count(r.skipped_files, 'skipped_files')
  const accepted = r.accepted ?? []
  if (!Array.isArray(accepted)) no('accepted must list each accepted gap ([] or left out when there are none)')
  const named = new Set()
  accepted.forEach((a, i) => {
    keysOf(a, ACCEPTED, `accepted[${i}]`)
    if (typeof a.gap !== 'string' || !a.gap.trim()) no(`accepted[${i}].gap names the criterion it accepts, as AC3`)
    const name = `accepted gap ${a.gap}`
    if (named.has(a.gap)) no(`${name} is listed twice`)
    named.add(a.gap)
    if (!LOGIN.test(String(a.by ?? ''))) no(`${name}: by is the GitHub login of the person who accepted it`)
    if (!/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(String(a.at ?? ''))) no(`${name}: at is the date it was recorded, as YYYY-MM-DD`)
    if (!ACCEPT_URL.test(String(a.url ?? ''))) no(`${name}: url links the PR comment or review that records it`)
  })
  const postMerge = r.post_merge ?? []
  if (!Array.isArray(postMerge)) no('post_merge must list each criterion left for after the merge ([] or left out when there are none)')
  const later = new Set()
  postMerge.forEach((p, i) => {
    keysOf(p, POST_MERGE, `post_merge[${i}]`)
    if (typeof p.gap !== 'string' || !p.gap.trim() || /[\r\n]/.test(p.gap)) no(`post_merge[${i}].gap names the criterion, as AC7`)
    const name = `post-merge criterion ${p.gap}`
    if (later.has(p.gap)) no(`${name} is listed twice`)
    later.add(p.gap)
    if (named.has(p.gap)) no(`${name} is also accepted: a criterion is accepted or left for after the merge, not both`)
    if (!POST_MERGE_NEEDS.includes(p.needs)) no(`${name}: needs must be one of ${POST_MERGE_NEEDS.join(', ')}; a criterion a test, a local run or a preview can check before the merge is a gap`)
    if (typeof p.step !== 'string' || !p.step.trim() || /[\r\n]/.test(p.step) || p.step.length > POST_MERGE_STEP_MAX) no(`${name}: step says on one line, within ${POST_MERGE_STEP_MAX} characters, what checks it after the merge`)
  })
  const settled = r.settled ?? []
  if (!Array.isArray(settled)) no('settled must list each criterion a Decisions entry settles ([] or left out when there are none)')
  const met = new Set()
  settled.forEach((x, i) => {
    keysOf(x, SETTLED, `settled[${i}]`)
    if (typeof x.gap !== 'string' || !x.gap.trim() || /[\r\n]/.test(x.gap)) no(`settled[${i}].gap names the criterion, as AC3`)
    const name = `settled criterion ${x.gap}`
    if (met.has(x.gap)) no(`${name} is listed twice`)
    met.add(x.gap)
    if (named.has(x.gap) || later.has(x.gap)) no(`${name} is also ${named.has(x.gap) ? 'accepted' : 'left for after the merge'}: a criterion a Decisions entry settles is met, not open`)
    if (typeof x.entry !== 'string' || /[\r\n]/.test(x.entry) || !settlingEntry(x.entry, x.gap)) no(`${name}: entry quotes, on one line, the ticket's dated Decisions entry that settles it, as "<yyyy-mm-dd> <who>: <what>", naming ${x.gap} and the evidence`)
  })
  const places = r.places ?? []
  if (!Array.isArray(places)) no('places must list the places of each gap on a criterion about every instance of something ([] or left out when there are none)')
  const placed = new Set()
  places.forEach((x, i) => {
    keysOf(x, PLACES, `places[${i}]`)
    if (!ONE_LINE(x.gap)) no(`places[${i}].gap names the gap's criterion, as AC2`)
    const name = `places of ${x.gap}`
    if (placed.has(x.gap)) no(`${name} are listed twice`)
    placed.add(x.gap)
    if (!ONE_LINE(x.search)) no(`${name}: search is the search that found them, on one line`)
    if (!Array.isArray(x.places) || !x.places.length || !x.places.every(ONE_LINE)) no(`${name}: places lists each place found, as file:line, one line each`)
  })

  if (!Array.isArray(r.seats) || !r.seats.length) no('seats must list every seat dispatched')
  const seats = new Map()
  r.seats.forEach((s, i) => {
    keysOf(s, SEAT, `seats[${i}]`)
    if (!s.role || typeof s.role !== 'string') no(`seats[${i}].role is required`)
    if (seats.has(s.role)) no(`seat ${s.role} is listed twice`)
    if (!VENDORS.includes(s.vendor)) no(`seat ${s.role}: vendor must be one of ${VENDORS.join(', ')}`)
    if (!SEAT_STATUSES.includes(s.status)) no(`seat ${s.role}: status must be ran, died or shadow`)
    if (s.status === 'shadow' && s.role === 'correctness') no('seat correctness runs on every round, so it is never in shadow')
    if (s.fallback != null && typeof s.fallback !== 'boolean') no(`seat ${s.role}: fallback must be true or false`)
    if (s.model != null && !/^[a-z][a-z0-9.-]*$/.test(String(s.model))) no(`seat ${s.role}: model is the model it was started on, as "sonnet"`)
    if (s.reason != null && (s.status !== 'died' || typeof s.reason !== 'string' || !s.reason.trim())) no(`seat ${s.role}: reason says why a seat died, as "timed out"`)
    for (const k of ['files_read', 'routed']) if (s[k] != null && !(Array.isArray(s[k]) && s[k].every(REPO_PATH))) no(`seat ${s.role}: ${k} must list repo-relative paths`)
    seats.set(s.role, s)
  })
  if (r.codex != null) {
    keysOf(r.codex, [...CODEX_ROLES, 'login', 'risky', 'subscription', 'ran', 'fault', 'fallback'], 'codex')
    // The configured models the login did not serve, each with the one its calls ran at instead.
    if ('fallback' in r.codex) {
      const f = r.codex.fallback
      const swaps = f && typeof f === 'object' && !Array.isArray(f) ? Object.entries(f) : []
      if (!swaps.length || !swaps.every(([from, to]) => CODEX_MODEL.test(from) && CODEX_MODEL.test(String(to)) && from !== to)) no('codex.fallback is each configured model and the one its calls ran at instead, as the "model fallback:" line gives it: {"<configured>": "<ran>"}')
    }
    // A configured model the reviews subscription would not serve (desk-codex exit 78, DS-1474): the
    // fault line desk-codex printed, so a verdict that ran same-vendor for it says why.
    if ('fault' in r.codex && !(ONE_LINE(r.codex.fault) && r.codex.fault.length <= CODEX_FAULT_MAX)) no(`codex.fault is the configuration fault desk-codex printed, on one line, within ${CODEX_FAULT_MAX} characters`)
    for (const role of CODEX_ROLES) if (role in r.codex && !CODEX_RUN.test(String(r.codex[role]))) no(`codex.${role} is <model>:<effort>, as desk-codex settings prints it`)
    if ('ran' in r.codex) {
      keysOf(r.codex.ran, CODEX_ROLES, 'codex.ran')
      for (const [role, model] of Object.entries(r.codex.ran)) {
        // null: its calls printed "ran a model codex did not report", so there is no model to compare.
        if (model === null) continue
        if (!CODEX_MODEL.test(String(model))) no(`codex.ran.${role} is the model desk-codex printed its ${role} calls ran ("desk-codex: ran <model> at <effort>")`)
        // A call on another model than the row names has failed (desk-codex exit 77): never a clean seat.
        const want = role in r.codex ? String(r.codex[role]).split(':')[0] : null
        if (!want || model === want) continue
        const why = `codex.ran.${role} is ${model}, not ${want}, the model config §3b Codex review names for the ${role}, so its calls failed (desk-codex exit 77)`
        if (role === 'finder' && [...seats.values()].some((s) => s.role === 'codex' && s.status === 'ran')) no(`${why}: the codex seat is "status": "died", with the reason desk-codex printed`)
        if (role === 'refuter' && r.findings?.some?.((f) => f?.refuted_by === 'codex')) no(`${why}: no finding is refuted by codex; those it answered are UNREFUTED`)
      }
    }
    if ('risky' in r.codex && !(r.codex.risky === 'no' || REPO_PATH(r.codex.risky))) no('codex.risky is the risky path that chose the finder\'s effort, or "no", as desk-codex settings prints it')
    if ('login' in r.codex && !codexLogins(r.codex.login)) no('codex.login names the Codex logins the calls ran on, as desk-codex prints them, comma-separated')
    if ('subscription' in r.codex && !SUBSCRIPTION.test(String(r.codex.subscription))) no('codex.subscription is the subscription that reviewed it by number, kind and plan, as desk-codex prints it ("#4 Codex Pro")')
    // A codex role's settings are recorded only where desk-codex ran the calls (the codex lever on),
    // and every desk-codex call names its subscription, so a codex seat that ran there without one
    // is a verdict that cannot say which subscription reviewed it (DS-1278 AC6). Only a saved round
    // re-rendered for an accepted re-verdict (`--reverdict`, savedRound) is exempt: a round saved
    // before desk-codex named subscriptions has none a worker could truthfully add.
    const desk = CODEX_ROLES.some((role) => role in r.codex)
    if (desk && !r[SAVED_ROUND] && !('subscription' in r.codex) && [...seats.values()].some((s) => (s.vendor === 'codex' || s.role === 'codex') && s.status === 'ran')) no('codex.subscription is required where a codex seat ran through desk-codex: add the subscription its calls printed ("desk-codex: on subscription #4 Codex Pro")')
    // So is the model each role's calls on Codex ran, which the record names (DS-1451 AC2): a finder seat
    // that ran there, and a refuter that refuted a finding. null where codex reported none.
    const onCodex = { finder: [...seats.values()].some((s) => s.role === 'codex' && (s.vendor ?? 'codex') === 'codex' && s.status === 'ran'),
      refuter: !!r.findings?.some?.((f) => f?.refuted_by === 'codex') }
    if (desk && !r[SAVED_ROUND]) for (const role of CODEX_ROLES) if (onCodex[role] && role in r.codex && !(r.codex.ran && role in r.codex.ran)) no(`codex.ran.${role} is required where the ${role} ran on Codex through desk-codex: add the model its calls printed ("desk-codex: ran <model> at <effort>"), or null where they printed "ran a model codex did not report"`)
  }
  // Correctness fires on every review, so a results file without it is a run that never finished.
  if (!seats.has('correctness')) no('seats must include correctness, which runs on every review')

  if (!Array.isArray(r.findings)) no('findings is required ([] when there are none)')
  const ids = new Set()
  const n = { p0: 0, p1: 0, p2: 0, deferred: 0, gaps, unrefuted: 0, partial: skipped }
  let cross = [...seats.values()].some((s) => s.vendor === 'codex' && s.status === 'ran')
  // The clean head before the conflict, where this round 1 carries a P2 on that ground.
  let cleanBefore = null
  r.findings.forEach((f, i) => {
    keysOf(f, FINDING, `findings[${i}]`)
    const name = f.id ? `finding ${f.id}` : `findings[${i}]`
    if (f.id != null && ids.has(f.id)) no(`${name} is listed twice`)
    ids.add(f.id)
    const seat = seats.get(f.seat)
    if (!seat) no(`${name}: seat ${f.seat} is not in seats`)
    if (seat.status === 'died') no(`${name}: seat ${f.seat} died, so it raised nothing`)
    const shadow = seat.status === 'shadow'
    if (shadow && (f.carried || f.deferred || f.fixed)) no(`${name}: seat ${f.seat} ran in shadow, so its finding is never outstanding: not carried, deferred or fixed`)
    if (!SEVERITIES.includes(f.severity)) no(`${name}: severity must be one of ${SEVERITIES.join(', ')}`)
    if (f.deferred != null && typeof f.deferred !== 'boolean') no(`${name}: deferred must be true or false`)
    if (f.carried != null && typeof f.carried !== 'boolean') no(`${name}: carried must be true or false`)
    if (f.fixed != null && typeof f.fixed !== 'boolean') no(`${name}: fixed must be true or false`)
    if (f.fixed) {
      if (f.carried || f.deferred) no(`${name}: a ${f.carried ? 'carried' : 'deferred'} finding is left unfixed, so it is not fixed`)
      if (f.severity === 'PREMISE' || f.result === 'REJECTED') no(`${name}: only an outstanding finding can be fixed`)
    }
    const anchorless = f.anchor != null
    if (anchorless) {
      if (f.anchor !== ANCHOR_MISSING) no(`${name}: anchor is "${ANCHOR_MISSING}", set by the anchor check, or left out (${JSON.stringify(f.anchor)})`)
      if (f.severity === 'PREMISE' || f.result !== 'REJECTED') no(`${name}: a finding whose anchor is missing is REJECTED before any refuter call`)
      if (f.refuted_by != null) no(`${name}: a finding rejected for a missing anchor reached no refuter, so it has no refuted_by`)
    }
    if (f.semantic != null && typeof f.semantic !== 'boolean') no(`${name}: semantic must be true or false`)
    if (f.check != null) {
      const fault = checkFault(f.check)
      if (fault) no(`${name}: ${fault}`)
      if (f.semantic) no(`${name}: a finding has a check or is semantic, not both`)
    }
    if (f.checked != null && typeof f.checked !== 'boolean') no(`${name}: checked must be true or false`)
    if (f.checked) {
      if (f.check == null) no(`${name}: a checked finding was settled by its saved check, so it names that check`)
      if (f.result !== 'CONFIRMED') no(`${name}: a checked finding's saved check still fails, so it is CONFIRMED`)
      if (f.refuted_by != null) no(`${name}: a checked finding was settled by its check, not a refuter, so it has no refuted_by`)
    }
    if (f.follow_up != null && !FOLLOW_UP.test(String(f.follow_up))) no(`${name}: follow_up must be the follow-up ticket's key, e.g. ABC-123 (${JSON.stringify(f.follow_up)})`)
    if (f.carried) {
      const at = f.where ? ` at ${f.where}` : ''
      if (f.severity !== 'P2') no(`${name}${at} is ${f.severity}: only a P2 can be carried, and a P0 or P1 blocks`)
      if (!fixRange && f.follow_up == null) {
        const record = r[AFTER_CONFLICT]
        if (!record?.from) no(`${name}${at}: a P2 is carried only from round ${FIX_RANGE_ROUND}; on round ${r.round} it is fixed, or split to a filed follow-up ticket named in follow_up${record?.why ? `. The exception for a first review after a conflict does not apply: ${record.why}` : ''}`)
        cleanBefore = record.from
      }
      if (f.deferred) no(`${name}${at}: a finding is carried or deferred, not both`)
      if (!/^[^\s:]+:\d+/.test(String(f.where ?? ''))) no(`${name}: a carried finding needs where as file:line, for the PR body`)
      if (f.result === 'REJECTED') no(`${name}${at}: a REJECTED finding is not outstanding, so there is nothing to carry`)
    }
    // An unproven premise is reported, never refuted and never counted.
    if (f.severity === 'PREMISE') return
    if (!RESULTS.includes(f.result)) no(`${name}: result must be one of ${RESULTS.join(', ')}`)
    // A shadow seat's refutation is no part of this verdict, so it never makes the run same-vendor.
    if (f.result === 'UNREFUTED') {
      if (f.refuted_by != null) no(`${name}: an UNREFUTED finding has no refuted_by`)
      if (!shadow) cross = false
    } else if (!anchorless && !f.checked) {
      if (!VENDORS.includes(f.refuted_by)) no(`${name}: refuted_by must be the refuter's vendor, one of ${VENDORS.join(', ')}, not its agent (${JSON.stringify(f.refuted_by ?? null)})`)
      if (f.refuted_by === seat.vendor && !shadow) cross = false
    }
    if (f.result === 'DUPLICATE' && (f.duplicate_of == null || f.duplicate_of === f.id)) no(`${name}: a DUPLICATE names the finding it duplicates in duplicate_of`)
    if (f.result !== 'DUPLICATE' && f.duplicate_of != null) no(`${name}: only a DUPLICATE has duplicate_of`)
  })
  const byId = new Map(r.findings.map((f) => [f.id, f]))
  const RANK = { P0: 0, P1: 1, P2: 2 }
  const counted = (f) => f.result === 'CONFIRMED' || f.result === 'UNREFUTED'
  const inShadow = (f) => seats.get(f.seat).status === 'shadow'
  const carried = []
  // Each counted finding's check, or semantic where it has none: the checks line.
  const checks = []
  let fixed = 0
  for (const f of r.findings) {
    if (f.severity === 'PREMISE' || f.result === 'REJECTED') continue
    if (f.result === 'DUPLICATE') {
      const target = byId.get(f.duplicate_of)
      if (!target) no(`finding ${f.id}: duplicate_of ${f.duplicate_of} is not in findings`)
      if (target.result === 'DUPLICATE') no(`finding ${f.id}: duplicate_of ${f.duplicate_of} is itself a DUPLICATE; name the finding that stands`)
      // Merged into a finding nobody counts, a counted seat's finding would drop out of the counts.
      if (!inShadow(f) && inShadow(target)) no(`finding ${f.id}: duplicate_of ${f.duplicate_of} is a shadow seat's, which is never counted; keep ${f.id} and mark the shadow one the DUPLICATE`)
      // Dropped only when the finding it duplicates is counted at the same severity or higher; a
      // duplicate of a rejected finding, or of a milder one, still stands.
      if (counted(target) && RANK[target.severity] <= RANK[f.severity]) continue
    }
    if (inShadow(f)) continue
    // A carried P2 leaves the blocking counts, so a verdict whose only outstanding findings are
    // carried reads clean to every gate, including one committed before carrying existed.
    if (f.carried) carried.push(f)
    else {
      n[f.severity.toLowerCase()]++
      if (f.fixed) fixed++
      checks.push({ ...(f.id != null ? { id: f.id } : {}), ...(f.where ? { where: String(f.where) } : {}), severity: f.severity,
        ...(f.check ? { check: f.check } : { semantic: true }) })
    }
    if (f.result === 'UNREFUTED') n.unrefuted++
    if (f.deferred) n.deferred++
  }
  // The shadow sample, null with no seat in shadow: its P0s and P1s confirmed (or merged into a counted
  // finding), and of those confirmed alone the ones no other seat's standing finding cites near: the misses.
  const shadowSeats = [...seats.values()].filter((s) => s.status === 'shadow').map((s) => s.role)
  let shadow = null
  if (shadowSeats.length) {
    const near = (a, b) => { const x = cite(a), y = cite(b); return !!x && !!y && x.path === y.path && (x.line == null || y.line == null || Math.abs(x.line - y.line) <= SHADOW_NEAR) }
    const standing = r.findings.filter((f) => !inShadow(f) && f.severity !== 'PREMISE' && f.result !== 'REJECTED')
    const merged = (f) => f.result === 'DUPLICATE' && !inShadow(byId.get(f.duplicate_of)) && counted(byId.get(f.duplicate_of))
    const confirmed = r.findings.filter((f) => inShadow(f) && (f.severity === 'P0' || f.severity === 'P1') && (f.result === 'CONFIRMED' || merged(f)))
    const missed = confirmed.filter((f) => f.result === 'CONFIRMED' && !standing.some((a) => near(f.where, a.where)))
    shadow = { seats: shadowSeats, confirmed: confirmed.length, missed: missed.length }
  }
  const comparison = compare(r, seats, byId)
  const light = lightRuns(r, seats, byId)
  let restsOn = null
  if (r.rests_on != null) {
    if (!Array.isArray(r.rests_on)) no('rests_on must list the repo-relative paths the seats read')
    r.rests_on.forEach((p, i) => {
      if (!REPO_PATH(p)) no(`rests_on[${i}] must be a repo-relative path on one line`)
    })
    restsOn = [...new Set(r.rests_on)].sort()
  }
  let targeted = null
  if (r.targeted != null) {
    const x = r.targeted
    keysOf(x, TARGETED, 'targeted')
    if (!fixRange) no(`a targeted round follows a review of the PR, so it is round ${FIX_RANGE_ROUND} or later`)
    if (!/^[0-9a-f]{40}$/.test(String(x.from ?? ''))) no('targeted.from must be the full SHA of the clean review it carries')
    if (x.from !== r.since) no('a targeted round reads on from the review it carries: since must be targeted.from')
    if (!/^[0-9a-f]{7,40}\.\.[0-9a-f]{7,40}$/.test(String(x.range ?? ''))) no('targeted.range must be the base range, <sha>..<sha>')
    if (!Array.isArray(x.files) || !x.files.length || !x.files.every(REPO_PATH)) no("targeted.files must list the base's changed files, repo-relative")
    if (!Array.isArray(x.users ?? []) || !(x.users ?? []).every(REPO_PATH)) no("targeted.users must list the PR's files that use them, repo-relative ([] when none)")
    targeted = { from: x.from, range: x.range, files: [...new Set(x.files)].sort(), users: [...new Set(x.users ?? [])].sort() }
  }
  let range = null
  if (r.range != null) {
    keysOf(r.range, ['kind', 'why'], 'range')
    if (!fixRange) no(`range is for round ${FIX_RANGE_ROUND} on; round ${r.round} reads the whole branch`)
    if (targeted) no('a targeted round names its range in targeted, not range')
    if (!RANGE_KINDS.includes(r.range.kind)) no(`range.kind must be one of ${RANGE_KINDS.join(', ')}, as review-range.mjs prints it`)
    const why = r.range.why
    if (typeof why !== 'string' || !why.trim() || /[\r\n]/.test(why) || why.length > RANGE_WHY_MAX) no(`range.why says on one line, within ${RANGE_WHY_MAX} characters, why this round read that range`)
    range = { kind: r.range.kind, why: why.trim() }
  }
  const died = [...[...seats.values()].filter((s) => s.status === 'died').map((s) => (s.reason ? `${s.role} (${s.reason.trim()})` : s.role)),
    ...(light?.absent ?? []).map((s) => `${s} (did not run)`)]
  n.partial += died.length
  if (cleanBefore && !isClean(n)) no(`a round 1 after a conflict carries its P2s only where confirmed P2s are all that is outstanding, and this one also has ${Object.entries(n).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(' ')}: the usual round 1 rule applies, so each P2 is fixed, or split to a filed follow-up ticket named in follow_up`)
  const fallback = [...seats.values()]
    .filter((s) => s.status !== 'shadow' && (s.fallback === true || (NAMED_SEATS.includes(reviewerOf(s.role)) && s.agent === 'general-purpose')))
    .map((s) => s.role)
  const refuters = [...new Set(r.findings.filter((f) => f.severity !== 'PREMISE' && f.refuted_by != null && !inShadow(f)).map((f) => f.refuted_by))]
  const anchorMissing = r.findings.filter((f) => f.anchor === ANCHOR_MISSING && !inShadow(f)).length
  // The codex seat's own figures, which the codex lever's guardrails weigh: whether it ran, its CONFIRMED
  // P0 and P1 findings, and of the round's CONFIRMED findings, how many are its and raised by no other
  // seat (none of theirs is a DUPLICATE of it; one of its own that is a DUPLICATE is not its). A seat in
  // shadow posts nothing, so its findings count in neither.
  const confirmed = r.findings.filter((f) => f.severity !== 'PREMISE' && f.result === 'CONFIRMED' && !inShadow(f))
  const echoed = new Set(r.findings.filter((f) => f.result === 'DUPLICATE' && f.seat !== 'codex' && !inShadow(f)).map((f) => f.duplicate_of))
  const codexFound = confirmed.filter((f) => f.seat === 'codex')
  const codexSeat = { runs: [...seats.values()].some((s) => s.role === 'codex' && s.status === 'ran') ? 1 : 0,
    p0_p1: codexFound.filter((f) => f.severity === 'P0' || f.severity === 'P1').length,
    unique: codexFound.filter((f) => !echoed.has(f.id)).length, confirmed: confirmed.length }
  // Each finder seat that ran (Bea, the requirements seat, finds no code findings): its CONFIRMED
  // findings, and, where it records both lists, how many files it read and how many of those lie
  // outside the changed files Phase 2 routed to it.
  const finderSeats = [...seats.values()].filter((s) => s.status === 'ran' && s.role !== 'requirements').map((s) => {
    const read = Array.isArray(s.files_read) && Array.isArray(s.routed) ? [...new Set(s.files_read)] : null
    const routed = new Set(s.routed ?? [])
    return { role: s.role, surviving: confirmed.filter((f) => f.seat === s.role).length, ...(s.model ? { model: s.model } : {}),
      ...(read ? { read: read.length, outside: read.filter((p) => !routed.has(p)).length } : {}) }
  })
  return { sha, round: r.round, codexSeat, finderSeats, since: fixRange ? r.since : null, cleanBefore, n, carried, checks, accepted, places, anchorMissing,
    postMerge: postMerge.map((p) => ({ gap: p.gap.trim(), needs: p.needs, step: p.step.trim() })),
    settled: settled.map((x) => ({ gap: x.gap.trim(), ...settlingEntry(x.entry, x.gap), entry: x.entry.trim().replace(/^[-*]\s+/, '') })), restsOn, targeted, range, fixed,
    refuterVendor: refuters.length > 1 ? 'mixed' : refuters[0] ?? null,
    vendor: cross ? 'codex-cross' : 'same-vendor', died, skipped, fallback, shadow, comparison, light, codex: r.codex ?? null,
    // The cold-read seat read the diff whichever subscription ran it: a Claude or Go reviewer's is
    // same-vendor (DS-1279), but it still read.
    codexRead: [...seats.values()].some((s) => s.role === 'codex' && s.status === 'ran') }
}

// Why the verdict refuses a results file, as it prints it, or null when it reads it: the one check the
// verdict runs before every output, and the prose check's contract for the results file.
export function validateResults(r) {
  try { tally(r) } catch (e) { if (e instanceof VerdictError) return e.message; throw e }
  return null
}

// The anchor check, run before Phase 4's refuter calls: each finding citing a file that does not exist
// at `head`, or a line past that file's end, comes back REJECTED with "anchor": "missing" and no
// refuted_by, so no refuter is called for it. Everything else comes back as it was: a finding with no
// file:line, a PREMISE, one already refuted, or a path outside the repo is the refuter's to judge.
// Returns { findings, rejected }, rejected listing the findings it marked. Throws VerdictError when
// head is not a commit here, so a failed git call never reads as every anchor missing.
export function checkAnchors(findings, head, { cwd = process.cwd() } = {}) {
  if (!Array.isArray(findings)) no('findings must be a list')
  const run = (dir, args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  if (!/^[0-9a-f]{40}$/.test(String(head ?? ''))) no('head must be the full 40-character reviewed SHA')
  if (run(cwd, ['cat-file', '-e', `${head}^{commit}`]).status !== 0) no(`${head.slice(0, 9)} is not a commit in ${cwd}`)
  const top = (run(cwd, ['rev-parse', '--show-toplevel']).stdout || '').trim()
  if (!top) no(`${cwd} is not inside a checkout`)
  // A cited path is from the repo's top, and a pathspec is read from the directory git runs in.
  const git = (...args) => run(top, args)
  const lines = new Map()
  // The cited file's line count at head, 0 when no file is there. git grep counts the lines of each
  // file under the pathspec, a last line with no newline included, and exits 1 when it matched none:
  // an empty file, or no file. Any other exit is git failing, which throws rather than reject.
  const lineCount = (path) => {
    if (!lines.has(path)) {
      const r = git('--literal-pathspecs', 'grep', '--no-color', '--text', '-z', '-c', '-e', '', head, '--', path)
      if (r.status !== 0 && r.status !== 1) no(`cannot count the lines of ${path} at ${head.slice(0, 9)}: ${(r.stderr || '').trim() || `git exited ${r.status}`}`)
      // -z prints each file as <head>:<path>\0<count>\n; a directory lists its files, never itself.
      const own = (r.stdout || '').split('\n').find((l) => l.startsWith(`${head}:${path}\0`))
      lines.set(path, own ? Number(own.slice(own.indexOf('\0') + 1)) : 0)
    }
    return lines.get(path)
  }
  const rejected = []
  const out = findings.map((f) => {
    if (!f || typeof f !== 'object' || f.severity === 'PREMISE' || f.result != null) return f
    const m = /^([^\s:]+):(\d+)/.exec(String(f.where ?? ''))
    if (!m) return f
    let path = m[1]
    if (path.startsWith('/')) {
      if (!path.startsWith(`${top}/`)) return f
      path = path.slice(top.length + 1).replace(/^\/+/, '')
    }
    // One file has many spellings (./a, a//b, a/./b, a/x/../b): the tree knows only the plain one.
    path = posix.normalize(path)
    if (path === '..' || path.startsWith('../') || path === '.') return f
    const line = Number(m[2])
    if (line >= 1 && line <= lineCount(path)) return f
    const marked = { ...f, result: 'REJECTED', anchor: ANCHOR_MISSING }
    delete marked.refuted_by
    rejected.push(marked)
    return marked
  })
  return { findings: out, rejected }
}

// How the anchor check reports a finding it rejected.
export const anchorLine = (f, head) => `${f.id ?? 'finding'} REJECTED: anchor not found, ${f.where} does not exist at ${head.slice(0, 7)}`

export const isClean = (n) => Object.values(n).every((v) => v === 0)

const plural = (c, one, many = `${one}s`) => `${c} ${c === 1 ? one : many}`

// The opening lines, in the exact form a gate reads.
export function render(r) {
  const t = tally(r)
  const { n } = t
  const marker = `<!-- desk-review:verdict v=1 sha=${t.sha} p0=${n.p0} p1=${n.p1} p2=${n.p2} deferred=${n.deferred} gaps=${n.gaps} unrefuted=${n.unrefuted} partial=${n.partial} vendor=${t.vendor} round=${t.round} -->`
  const parts = []
  const listed = [['P0', n.p0], ['P1', n.p1], ['P2', n.p2]].filter(([, c]) => c).map(([s, c]) => `${c} ${s}`)
  if (listed.length) parts.push(`${listed.join(', ')} outstanding`)
  if (n.deferred) parts.push(`${n.deferred} deferred`)
  if (n.unrefuted) parts.push(`${n.unrefuted} unrefuted`)
  if (t.skipped) parts.push(`${plural(t.skipped, 'file')} not reviewed`)
  if (t.died.length) parts.push(`${t.died.join(', ')} ${t.died.length === 1 ? 'seat' : 'seats'} died`)
  if (n.gaps) parts.push(`${plural(n.gaps, 'requirement gap')} open`)
  // Worded so no count sits before "P2": a gate reads "<n> P2" in a heading as an open finding.
  const carried = t.carried.length ? `P2 findings carried: ${t.carried.length}` : ''
  const accepted = t.accepted.length ? `requirement gaps accepted: ${t.accepted.length}` : ''
  const later = t.postMerge.length ? `criteria left for after the merge: ${t.postMerge.length}` : ''
  const anchors = t.anchorMissing ? `findings rejected for a missing anchor: ${t.anchorMissing}` : ''
  const kept = [carried, accepted, later, anchors].filter(Boolean)
  const verdict = isClean(n)
    ? `${carried ? 'No P0 or P1 findings' : 'No P0, P1 or P2 findings'}${kept.map((k) => `; ${k}`).join('')}`
    : `not clean: ${[...parts, ...kept].join(', ')}`
  const range = t.targeted ? `, targeted after base range ${t.targeted.range}` : t.since ? `, ${rangeName(t)}` : ''
  const fell = t.fallback.length ? ` · ${plural(t.fallback.length, 'fallback seat')} (${t.fallback.join(', ')})` : ''
  const heading = `**desk-review, round ${t.round}${range}: ${verdict} at \`${t.sha.slice(0, 7)}\`** · ${how(t)}${fell}`
  const lines = ['<!-- desk-review:local -->', marker, heading]
  if (t.since) lines.push(`<!-- desk-review:carried v=1 p2=${t.carried.length} since=${t.since} -->`)
  // Round 1 has no fix range, so its line, only when it carried a split P2, has no since.
  else if (t.carried.length) lines.push(`<!-- desk-review:carried v=1 p2=${t.carried.length} -->`)
  if (t.accepted.length) lines.push(`<!-- desk-review:accepted v=1 gaps=${t.accepted.length} -->`)
  if (t.postMerge.length) lines.push(postMergeMarker(t.postMerge))
  lines.push(`<!-- desk-review:method v=1 fallback=${t.fallback.length} -->`)
  if (t.restsOn) lines.push(`<!-- desk-review:rests-on v=1 files=${markerJson(t.restsOn)} -->`)
  if (t.targeted) lines.push(...targetedLines(t))
  if (t.range) lines.push(`Range read: ${t.range.why.replace(/`/g, "'")}`)
  // Last, so every line a gate or test reads by its place keeps it.
  if (t.checks.length) lines.push(checksMarker(t.checks))
  if (t.places.length) lines.push(placesMarker(t.places))
  return lines.join('\n')
}

// What a round from round 2 read, as the heading and the carried section name it. Never a SHA in
// backticks: the gate reads one in the heading as the SHA it attests.
const RANGE_NAMES = { fix: 'fix range', rebase: 'fix range after a rebase', merge: 'fix range after a base merge' }
function rangeName(t) {
  const from = `${t.since.slice(0, 7)}..${t.sha.slice(0, 7)}`
  if (t.range?.kind === 'whole') return `whole branch ${from}`
  return `${RANGE_NAMES[t.range?.kind ?? 'fix']} ${from}`
}

// JSON for a marker line, with every ">" escaped, so nothing in it can close the comment.
const markerJson = (x) => JSON.stringify(x).replace(/>/g, '\\u003e')
// A marker line holding a list: how many `counted` it has, then the items.
const itemsMarker = (name, counted, items) => `<!-- desk-review:${name} v=1 ${counted}=${items.length} items=${markerJson(items)} -->`
// The post-merge line. desk/bin/undraft.mjs postMergeIn reads it back.
const postMergeMarker = (items) => itemsMarker('post-merge', 'gaps', items)
// The checks line: each counted finding with its check or semantic. desk/bin/fix-tries.mjs reviewChecks
// reads it back.
const checksMarker = (items) => itemsMarker('checks', 'findings', items)
// The places line: each listed gap's search and places. desk/bin/fix-tries.mjs reviewPlaces reads it back.
const placesMarker = (items) => itemsMarker('places', 'gaps', items)

// What a targeted round re-read at this head and what it carried from the clean review it follows.
const code = (p) => `\`${p.replace(/`/g, "'")}\``
function targetedLines(t) {
  const x = t.targeted
  const users = x.users.length ? `the PR's code that uses them, ${x.users.map(code).join(', ')}` : "the PR's code that uses them (none of its changed files names one)"
  return [
    `<!-- desk-review:targeted v=1 from=${x.from} range=${x.range} -->`,
    `Targeted re-review at \`${t.sha.slice(0, 7)}\`: re-reviewed ${x.files.map(code).join(', ')}, which the base range \`${x.range}\` changed, and ${users}. ` +
      `Carried, not re-read: the rest of the review posted on \`${x.from.slice(0, 7)}\`, whose own diff is unchanged.`,
  ]
}

const how = (t) => `${t.vendor === 'codex-cross'
  ? 'codex read the diff cold · refuted cross-vendor'
  : `same-vendor${t.codexRead ? '' : ' · codex did not read the diff'}`}${codexRuns(t)}`
const codexRuns = (t) => {
  const risky = (role) => (role === 'finder' && t.codex.risky && t.codex.risky !== 'no' ? ` for risky path ${t.codex.risky}` : '')
  const runs = CODEX_ROLES.filter((role) => t.codex?.[role]).map((role) => `${role} ${t.codex[role].replace(':', ' at ')}${risky(role)}`)
  const on = (t.codex?.login ? ` · on Codex login${t.codex.login.includes(',') ? 's' : ''} ${t.codex.login}` : '')
    + (t.codex?.subscription ? ` · reviewed by subscription ${t.codex.subscription}` : '')
    + (Object.values(t.codex?.ran ?? {}).some((m) => m != null) ? ` · ran ${[...new Set(Object.values(t.codex.ran).filter((m) => m != null))].join(', ')}` : '')
  const fault = t.codex?.fault ? ` · codex not run: ${t.codex.fault.trim().replace(/^(?:desk-codex: )?config fault: /, 'config fault: ').replace(/`/g, "'")}` : ''
  const swaps = Object.entries(t.codex?.fallback ?? {}).map(([from, to]) => `${to} in place of ${from}, which its login does not serve`)
  const fallback = swaps.length ? ` · codex model fallback: ${swaps.join('; ')}` : ''
  return `${runs.length ? ` · codex ${runs.join(', ')}${on}` : on}${fallback}${fault}`
}

// The PR body's line on how the review ran: its rounds, its vendor and its fallback seats.
export function methodLine(r) {
  const t = tally(r)
  const roles = t.fallback.length ? ` (${t.fallback.join(', ')})` : ''
  return `desk-review: ${plural(t.round, 'round')}, last at \`${t.sha.slice(0, 7)}\` · ${how(t)} · fallback seats: ${t.fallback.length}${roles}`
}

// Who ran a round: desk-ticket's Stage 4b self-review, a review of the PR, or the blind audit.
const REVIEWERS = ['self', 'pr', 'audit']

// The round's findings as one marker line the pass records in the ticket's findings file: the counts
// the verdict attests, how many of them the round then fixed, whether it carried a clean review past a
// base move (a targeted round), who refuted (claude, codex, mixed, or null with nothing refuted), the
// codex seat's figures (tally's codexSeat), and on a round with seats in shadow what they confirmed and
// what of it the round's own seats missed, on a comparison round what its smaller panel would have missed
// (compare), on a sonnet-light round the reviewers it moved and what a Sonnet run missed (lightRuns), and each finder seat's own figures (tally's finderSeats), whose tokens the pass adds from the
// worker's log (desk/bin/seat-usage.mjs). `run` is the review's id and
// `fingerprint` what the round read as it started, each null where it has none.
export function findingsLine(r, reviewer, { run = null, fingerprint = null } = {}) {
  if (!REVIEWERS.includes(reviewer)) no(`--reviewer must be one of ${REVIEWERS.join(', ')}`)
  const t = tally(r)
  return `AUTOPILOT_FINDINGS: ${JSON.stringify({ round: t.round, reviewer, head: t.sha, p0: t.n.p0, p1: t.n.p1, p2: t.n.p2,
    fixed: t.fixed, carried: !!t.targeted, refuter_vendor: t.refuterVendor, codex: t.codexSeat, seats: t.finderSeats,
    ...(t.shadow ? { shadow_confirmed: t.shadow.confirmed, shadow_missed: t.shadow.missed } : {}),
    ...(t.comparison ? { comparison: t.comparison } : {}),
    ...(t.light ? { light: { seats: t.light.seats, both: t.light.both, misses: t.light.misses } } : {}),
    ...(run ? { review_run: run } : {}), ...(fingerprint ? { fingerprint } : {}) })}`
}
// What a round's results file says of it by its name and what lies beside it: the review's id, the <run>
// it is named by, and the fingerprint review-fingerprint.mjs wrote as the round started, or null: none was
// written, or it is of another head. The pass checks its hash (desk/bin/findings.mjs).
function roundOf(file, sha) {
  const run = /(?:^|\/)desk-review-results-([A-Za-z0-9-]+)\.json$/.exec(file)?.[1] ?? null
  try {
    const f = JSON.parse(readFileSync(file.replace(/\.json$/, '.fingerprint.json'), 'utf8'))
    return { run, fingerprint: f?.inputs?.head === sha ? f : null }
  } catch { return { run } }
}

// The PR body's section for the carried findings, file:line each, or '' when none are carried.
export function carriedSection(r) {
  const t = tally(r)
  if (!t.carried.length) return ''
  const rows = t.carried.map((f) => `- \`${f.where}\`${f.title ? ` ${f.title}` : ''}${f.id ? ` (${f.id})` : ''}${f.follow_up ? `, follow-up ${f.follow_up}` : ''}`)
  return [
    '### Carried review findings',
    t.since
      ? `desk-review round ${t.round} read the ${rangeName(t)}. ` +
        `These P2 findings are left for later: from round ${FIX_RANGE_ROUND} only P0 and P1 block.`
      : t.cleanBefore ? `desk-review round ${t.round} read the whole branch at ${t.sha.slice(0, 7)}, after a merge conflict was resolved. ` +
        `The PR had reviewed clean at ${t.cleanBefore.slice(0, 7)} before it, so these P2 findings are left for later.`
      : `desk-review round ${t.round} read the whole branch at ${t.sha.slice(0, 7)}. ` +
        'These P2 findings were split to the follow-up tickets named, rather than fixed here.',
    ...rows,
  ].join('\n')
}

// The review body's section for the accepted gaps: who accepted each, when, and the link to the
// record; '' when none is accepted. Its heading never names requirement gaps, which a reader of the
// body (fix-tries.mjs reviewGaps) takes for the open ones.
export function acceptedSection(r) {
  const t = tally(r)
  if (!t.accepted.length) return ''
  return [
    '### Accepted gaps',
    'The person accepted these requirement gaps, so the verdict does not count them in `gaps`:',
    ...t.accepted.map((a) => `- ${a.gap}: accepted by \`${a.by}\` on ${a.at.slice(0, 10)}, ${a.url}`),
  ].join('\n')
}

// The review body's section for the criteria left for after the merge: each with what it needs and the
// step that checks it; '' when there are none. Its heading never names requirement gaps, which a reader
// of the body (fix-tries.mjs reviewGaps) takes for the open ones.
export function postMergeSection(r) {
  const t = tally(r)
  if (!t.postMerge.length) return ''
  return [
    '### After the merge',
    'Only a live system, an operator or a person can check these criteria, so the verdict does not count them in `gaps`. Each becomes a follow-on step for after the merge:',
    ...t.postMerge.map((p) => `- ${p.gap} (needs ${p.needs}): ${p.step}`),
  ].join('\n')
}

// The review body's section for the criteria the ticket's Decisions settle: each with the entry it
// rests on and who decided; '' when there are none. Its heading never names requirement gaps, which a
// reader of the body (fix-tries.mjs reviewGaps) takes for the open ones.
export function settledSection(r) {
  const t = tally(r)
  if (!t.settled.length) return ''
  return [
    '### Settled by the ticket\'s Decisions',
    'A dated Decisions entry on the ticket settles each of these criteria, so the verdict counts it met, as the entry amends it:',
    ...t.settled.map((x) => `- ${x.gap}: decided by ${x.who} on ${x.date}: "${x.entry}"`),
  ].join('\n')
}

// Why the review gate would reject a review body posted at `head`, or null: no verdict marker it reads,
// a marker for another commit, a vendor other than the one the gate requires, or a heading that
// contradicts a clean marker. gate: the review-gate.mjs module (parseVerdict, headingMismatch, COUNTS).
// Counts that are not clean are no format fault: a review may hand its findings on.
export function gateRejects(body, head, gate, vendor = '') {
  const v = gate.parseVerdict(body)
  if (!v) return 'the gate reads no verdict in it: its first line must be the local-review marker and its second the v=1 verdict marker'
  if (v.sha !== head) return `its verdict marker attests ${v.sha.slice(0, 9)}, not the head ${String(head).slice(0, 9)}`
  if (vendor && v.vendor !== vendor) return `its verdict marker says vendor=${v.vendor}, and the gate requires ${vendor}`
  const clean = Array.isArray(gate.COUNTS) && gate.COUNTS.every((k) => v[k] === 0)
  if (clean) return gate.headingMismatch?.(v) ?? null
  return v.heading ? null : 'the review has no visible heading under its markers'
}

// The review gate a repo runs: its own copy, else desk's template beside this install or this source tree.
function gatePath() {
  const home = process.env.DESK_HOME || `${process.env.HOME}/.claude/desk`
  const here = fileURLToPath(new URL('../../../desk/templates/scripts/desk/review-gate.mjs', import.meta.url))
  return ['scripts/desk/review-gate.mjs', `${home}/templates/scripts/desk/review-gate.mjs`, here].find((p) => existsSync(p))
}
// The vendor the repo's desk-gate.yml requires (REQUIRE_VENDOR), or ''.
function gateVendor() {
  try { return /REQUIRE_VENDOR:\s*['"]?([a-z-]*)/.exec(readFileSync('.github/workflows/desk-gate.yml', 'utf8'))?.[1] ?? '' } catch { return '' }
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
})()
if (isMain && process.argv[2] === '--check') {
  // node verdict.mjs --check <review body> <head sha>: exit 0 when the gate reads it, 1 naming why not.
  const [file, head, ...rest] = process.argv.slice(3)
  const path = gatePath()
  let body
  try { body = readFileSync(file ?? '', 'utf8') } catch (e) { body = e }
  const fail = !file || !/^[0-9a-f]{40}$/.test(head ?? '') || rest.length ? 'usage: verdict.mjs --check <review body file> <full head sha>'
    : !path ? "no review-gate.mjs found: neither scripts/desk/review-gate.mjs here nor desk's template"
    : body instanceof Error ? `cannot read ${file}: ${body.message}` : null
  if (fail) { process.stderr.write(`verdict.mjs: ${fail}\n`); process.exit(2) }
  const gate = await import(pathToFileURL(resolve(path)).href)
  if (typeof gate.parseVerdict !== 'function') { process.stderr.write(`verdict.mjs: ${path} exports no parseVerdict, so its verdict format cannot be checked\n`); process.exit(2) }
  const why = gateRejects(body, head, gate, gateVendor())
  process.stdout.write(why ? `REJECTED by ${path}: ${why}\n` : `ok: ${path} reads its verdict at ${head.slice(0, 9)}\n`)
  process.exit(why ? 1 : 0)
} else if (isMain && process.argv[2] === '--anchors') {
  // node verdict.mjs --anchors <results.json> <head sha>: run from a checkout holding head.
  try {
    const [file, head, ...rest] = process.argv.slice(3)
    if (!file || !head || rest.length) no('usage: verdict.mjs --anchors <results.json> <full head sha>')
    let r
    try { r = JSON.parse(readFileSync(file, 'utf8')) } catch (e) { no(`cannot read ${file}: ${e.message}`) }
    if (!r || typeof r !== 'object' || !Array.isArray(r.findings)) no(`${file} has no findings list`)
    const { findings, rejected } = checkAnchors(r.findings, head)
    if (rejected.length) writeFileSync(file, `${JSON.stringify({ ...r, findings }, null, 2)}\n`)
    for (const f of rejected) process.stdout.write(`${anchorLine(f, head)}\n`)
    process.stdout.write(`anchors: ${plural(rejected.length, 'finding')} rejected for a missing anchor, ${findings.length - rejected.length} left as they were\n`)
  } catch (e) {
    process.stderr.write(`verdict.mjs: ${e.message}\n`)
    process.exit(2)
  }
} else if (isMain) {
  try {
    const args = process.argv.slice(2)
    const reverdict = args.includes('--reverdict')
    if (reverdict) args.splice(args.indexOf('--reverdict'), 1)
    let reviewer = null
    if (args[0] === '--findings') {
      const at = args.indexOf('--reviewer')
      if (at < 0) no('usage: verdict.mjs --findings <results.json> --reviewer <self|pr>')
      reviewer = args.splice(at, 2)[1] ?? ''
    }
    const modes = { '--carried': carriedSection, '--method': methodLine, '--accepted': acceptedSection, '--post-merge': postMergeSection, '--settled': settledSection, '--findings': (r) => findingsLine(r, reviewer, roundOf(file, r.sha)) }
    const mode = Object.hasOwn(modes, args[0] ?? '') ? args[0] : null
    const [file, ...rest] = mode ? args.slice(1) : args
    if (!file || rest.length) no('usage: verdict.mjs [--reverdict] [--carried | --method | --accepted | --post-merge | --settled | --findings … --reviewer <self|pr>] <results.json>')
    let r
    try { r = JSON.parse(readFileSync(file, 'utf8')) } catch (e) { no(`cannot read ${file}: ${e.message}`) }
    if (reverdict) r = savedRound(r)
    if (needsConflictRecord(r)) r = afterConflict(r, conflictRecord(r.sha))
    const refused = validateResults(r)
    if (refused) no(refused)
    const out = mode ? modes[mode](r) : render(r)
    if (out) process.stdout.write(`${out}\n`)
  } catch (e) {
    process.stderr.write(`verdict.mjs: ${e.message}\n`)
    process.exit(2)
  }
}
