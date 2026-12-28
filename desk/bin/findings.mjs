// The review findings log: one JSON line per review round in <state>/workers/<KEY>.findings.jsonl,
// for the levers evaluation to compare review quality between arms without reading any prose:
//
//   {"ticket", "round", "reviewer": "self"|"pr"|"audit", "head", "p0", "p1", "p2", "fixed",
//    "carried", "refuter_vendor", "codex", "run", "at"}, and "from" on a line recordCarry wrote; "codex"
//    is {"runs", "p0_p1", "unique", "confirmed"}, the codex seat's figures, on a line that printed them;
//    "seats", each finder seat that ran as {"role", "surviving", "read"?, "outside"?, "input", "output",
//    "cache_write", "cache_write_1h", "cache_read", "tool_calls", "model"}, on a line that printed them,
//    those from "input" on added here from the log (seat-usage.mjs), null where not found, and the last
//    five absent on a line written before they were recorded;
//    "comparison" on a round weighed against a smaller panel (rereview-seats.mjs), {"left_out": [role],
//    "misses": [{"id"?, "seats", "severity", "where"?, "title"?}], "incomplete": [why]}, complete while
//    "incomplete" is empty; "light" on a round of the finder-model lever's sonnet-light value, {"seats":
//    [role moved], "both", "misses": [{"role", "id"?, "severity", "where"?, "title"?}]}, a miss a P0 or P1
//    only the role's Opus run confirmed (light-reviewers.mjs); and "shadow_confirmed" and "shadow_missed" on a round that ran review seats in shadow; "source"
//    "verdict" on a line whose counts are a verdict marker's alone, so its fixed, refuter_vendor and
//    codex are not known; and "backfilled" on a line findings-backfill.mjs wrote
//
// A round's counts come from the `AUTOPILOT_FINDINGS: <json>` line desk-review's `verdict.mjs --findings`
// computes from the round's results file: as the worker repeated it in its reply, else as its own
// verdict.mjs call printed it, since workers often leave it in the tool result. A round with no line
// whose verdict marker has no P0 or P1 is recorded from that marker. Any other round the worker
// shows ending without a line (a verdict marker with no line for that head and round, or a
// Stage 4b it left with no line at all) writes no line: it goes in the ticket's run record,
// <state>/workers/<KEY>.runs.jsonl, as findings_missing, with the marker's P0, P1 and P2 counts beside it
// as "verdict", so a gap is never read as a clean round; findings-backfill.mjs recovers what it can of
// those. A verdict whose line some earlier log already recorded is not missing, where that line's P0 and
// P1 counts are the verdict's: a self-review and a PR review can both run round 1 at one head, and a
// clean one never stands for one that found something. A Stage 4b the worker stated
// as skipped (`SELF-REVIEW skipped`, or `review=SKIPPED` in its AUTOPILOT_DONE) ran no round, so it is
// not missing either; one that ran a review other than desk-review (a repo-local §4 Local review
// command) has no results file to count, and is.
//
// A verdict the pass carries to a rebased head, with no round run there, is recorded by recordCarry:
// a pr line at the new head with the carried verdict's counts, fixed 0 and carried true.
//
// A line also holds "review_run", the id its review picked (the <run> of its results file), and its round's
// "fingerprint", what the round read as it started (review-fingerprint.mjs): {"v", "hash", "started",
// "inputs"}. The findings file keeps one line per reviewer, head and round, which its readers count by; a
// later round that repeats all three, told apart by its review_run, goes in the run record as round_repeat,
// and duplicate-rounds.mjs reads both (roundRows). A line with no review_run is one round however often it
// is printed.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MARKER, readLog } from './harvest.mjs';
import { pairs } from './desk-env.mjs';
import { shellCommands } from './log-tool-calls.mjs';
import { inputsHash } from './not-now.mjs';
import { latestReview } from './undraft.mjs';
import { SEAT_CACHE, seatUsage } from './seat-usage.mjs';

const REVIEWERS = ['self', 'pr', 'audit'];
const COUNTS = ['p0', 'p1', 'p2', 'fixed'];
const REFUTERS = ['claude', 'codex', 'mixed'];
// The codex seat's figures on a line (verdict.mjs tally's codexSeat): whether it ran (0 or 1), its
// confirmed P0 and P1 findings, its confirmed findings no other seat raised, and every confirmed finding.
const CODEX_SEAT = ['runs', 'p0_p1', 'unique', 'confirmed'];
// A finder seat's role on a line's `seats` (verdict.mjs tally's finderSeats).
const SEAT_ROLE = /^[a-z][a-z0-9-]*$/;
// The verdict marker desk-review posts; its own fields are fixed by verdict.mjs render.
const VERDICT = /<!-- desk-review:verdict v=1 sha=([0-9a-f]{40}) ([^>]*?)\bround=(\d+) -->/g;
// Whether a review's text marks it targeted (verdict.mjs render): it re-read only what a base move
// changed, so its findings line has carried true.
export const isTargeted = (text) => text.includes('<!-- desk-review:targeted ');
// A Stage 4b stated as a skip (desk-ticket's SELF-REVIEW block): no review round ran.
const SKIPPED = /\bSELF-REVIEW skipped\b/g;

export const findingsPath = (state, key) => join(state, 'workers', `${key}.findings.jsonl`);
export const runsPath = (state, key) => join(state, 'workers', `${key}.runs.jsonl`);

// The JSON object `text` opens with, words run on after it left out, or undefined.
function leadingObject(text) {
  for (let end = text.indexOf('}'); end >= 0; end = text.indexOf('}', end + 1)) {
    try { return JSON.parse(text.slice(0, end + 1)); } catch { /* a nested object's brace: read on */ }
  }
  return undefined;
}

// Bumped when the inputs a fingerprint covers, or how one is read, change: fingerprints of two versions
// never match.
export const FINGERPRINT_VERSION = 1;
const hashOf = (v, inputs) => inputsHash({ v, inputs: Object.keys(inputs).sort().map((k) => [k, inputs[k]]) });
export const fingerprintOf = (inputs, started, v = FINGERPRINT_VERSION) => ({ v, hash: hashOf(v, inputs), started, inputs });
// A printed fingerprint of a round at `head`, or null where it does not read: a worker copies the line by
// hand, so one whose inputs no longer give its hash, or that names another head, is no fingerprint.
function readFingerprint(f, head) {
  const inputs = f?.inputs;
  if (!Number.isInteger(f?.v) || !inputs || typeof inputs !== 'object' || Array.isArray(inputs) || !Number.isFinite(Date.parse(f.started))) return null;
  return inputs.head === head && f.hash === hashOf(f.v, inputs) ? { v: f.v, hash: f.hash, started: f.started, inputs } : null;
}

// A printed comparison (verdict.mjs compare), or null where it does not read: it only measures, so one a
// worker garbled is left out rather than costing the round its line.
function readComparison(c) {
  const list = (v, ok) => Array.isArray(v) && v.every(ok);
  const role = (s) => SEAT_ROLE.test(String(s ?? ''));
  const miss = (m) => list(m?.seats, role) && m.seats.length > 0 && ['P0', 'P1'].includes(m.severity) && ['id', 'where', 'title'].every((k) => m[k] == null || typeof m[k] === 'string');
  if (!c || !list(c.left_out, role) || !list(c.misses, miss) || !list(c.incomplete, (w) => typeof w === 'string')) return null;
  return { left_out: c.left_out, misses: c.misses.map(({ id, seats, severity, where, title }) => ({ id, seats, severity, where, title })), incomplete: c.incomplete };
}

// A printed `light` (verdict.mjs lightRuns), or null where it does not read.
function readLight(c) {
  const roles = (v) => Array.isArray(v) && v.length > 0 && v.every((s) => SEAT_ROLE.test(String(s ?? '')));
  const miss = (m) => SEAT_ROLE.test(String(m?.role ?? '')) && ['P0', 'P1'].includes(m.severity) && ['id', 'where', 'title'].every((k) => m[k] == null || typeof m[k] === 'string');
  if (!c || !roles(c.seats) || typeof c.both !== 'boolean' || !Array.isArray(c.misses) || !c.misses.every(miss)) return null;
  return { seats: c.seats, both: c.both, misses: c.misses.map(({ role, id, severity, where, title }) => ({ role, id, severity, where, title })) };
}

// One printed line: {ok: true, line} or {ok: false, why}.
export function parseFindings(raw) {
  const text = String(raw ?? '').trim();
  let d;
  try { d = JSON.parse(text); } catch { d = leadingObject(text); }
  if (d === undefined) return { ok: false, why: 'not JSON' };
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, why: 'not a JSON object' };
  if (!Number.isInteger(d.round) || d.round < 1) return { ok: false, why: 'round must be a whole number from 1' };
  if (!REVIEWERS.includes(d.reviewer)) return { ok: false, why: `reviewer must be one of ${REVIEWERS.join(', ')}` };
  if (!/^[0-9a-f]{7,40}$/.test(String(d.head ?? ''))) return { ok: false, why: 'head must be the reviewed SHA' };
  for (const k of COUNTS) if (!Number.isInteger(d[k]) || d[k] < 0) return { ok: false, why: `${k} must be a whole number` };
  if (d.fixed > d.p0 + d.p1 + d.p2) return { ok: false, why: 'fixed is more than the round found' };
  if (typeof d.carried !== 'boolean') return { ok: false, why: 'carried must be true or false' };
  if (d.refuter_vendor != null && !REFUTERS.includes(d.refuter_vendor)) return { ok: false, why: `refuter_vendor must be one of ${REFUTERS.join(', ')}, or null` };
  const shadow = 'shadow_confirmed' in d || 'shadow_missed' in d;
  if (shadow && !(Number.isInteger(d.shadow_confirmed) && Number.isInteger(d.shadow_missed) && d.shadow_missed >= 0 && d.shadow_missed <= d.shadow_confirmed)) {
    return { ok: false, why: 'shadow_confirmed and shadow_missed must be whole numbers, missed no more than confirmed' };
  }
  let codex = null;
  if (d.codex != null) {
    const c = d.codex;
    if (typeof c !== 'object' || Array.isArray(c) || CODEX_SEAT.some((k) => !Number.isInteger(c[k]) || c[k] < 0)) return { ok: false, why: `codex must hold ${CODEX_SEAT.join(', ')} as whole numbers` };
    if (c.runs > 1 || c.unique > c.confirmed || c.p0_p1 > c.confirmed) return { ok: false, why: 'codex counts more than the round ran or confirmed' };
    codex = Object.fromEntries(CODEX_SEAT.map((k) => [k, c[k]]));
  }
  let seats = null;
  if (d.seats != null) {
    const whole = (v) => Number.isInteger(v) && v >= 0;
    if (!Array.isArray(d.seats) || d.seats.some((s) => !s || typeof s !== 'object' || !SEAT_ROLE.test(String(s.role ?? '')) || !whole(s.surviving)
      || ('read' in s || 'outside' in s ? !(whole(s.read) && whole(s.outside) && s.outside <= s.read) : false))) {
      return { ok: false, why: 'seats must list each finder seat as {role, surviving}, with read and outside (no more than read) where known' };
    }
    seats = d.seats.map((s) => ({ role: s.role, surviving: s.surviving, ...(typeof s.model === 'string' ? { model: s.model } : {}), ...('read' in s ? { read: s.read, outside: s.outside } : {}) }));
  }
  const { round, reviewer, head, p0, p1, p2, fixed, carried } = d;
  const fingerprint = readFingerprint(d.fingerprint, head);
  const comparison = readComparison(d.comparison);
  // A miss ends the trial, so a line that garbles one is refused, and its verdict.mjs's own print stands.
  const light = d.light == null ? null : readLight(d.light);
  if (d.light != null && !light) return { ok: false, why: 'light must hold seats, both and misses, as verdict.mjs prints them' };
  const review = /^[A-Za-z0-9-]{1,100}$/.test(String(d.review_run ?? '')) ? d.review_run : null;
  return { ok: true, line: { round, reviewer, head, p0, p1, p2, fixed, carried, refuter_vendor: d.refuter_vendor ?? null, ...(codex ? { codex } : {}), ...(seats ? { seats } : {}),
    ...(shadow ? { shadow_confirmed: d.shadow_confirmed, shadow_missed: d.shadow_missed } : {}), ...(comparison ? { comparison } : {}), ...(light ? { light } : {}), ...(review ? { review_run: review } : {}), ...(fingerprint ? { fingerprint } : {}) } };
}

// The line a verdict marker's counts give a round, or null where they do not read: fixed 0, refuter_vendor
// null and no codex figures, none of which a marker holds.
function markerLine({ head, round, p0, p1, p2 }, reviewer, carried) {
  const p = parseFindings(JSON.stringify({ round: Number(round), reviewer, head, p0: Number(p0), p1: Number(p1), p2: Number(p2), fixed: 0, carried, refuter_vendor: null }));
  return p.ok ? p.line : null;
}
// The same for a round known by its marker alone, `source` saying so; a targeted one's `verdict` has
// carried true.
export function verdictLine(verdict, reviewer) {
  const line = markerLine(verdict, reviewer, !!verdict.carried);
  return line && { ...line, source: 'verdict' };
}
// Whether two records of one round, a line or a marker each, agree on its P0 and P1 findings.
export const sameCounts = (a, b) => ['p0', 'p1'].every((k) => Number(a[k]) === Number(b[k]));

// Whether a shell command runs desk-review's verdict.mjs, by its path or through a variable holding it.
const runsVerdict = (cmd) => typeof cmd === 'string' && cmd.includes('verdict.mjs')
  && shellCommands(cmd).some((w) => w.some((x) => /(?:^|\/)node$/.test(x)) && w.some((x) => /(?:^|\/)verdict\.mjs$|^\$/.test(x)));

// What a worker log shows of its review rounds, in order: `lines` printed, `unreadable` [{why, raw}] the
// worker said that do not read, and `missing` rounds that ended with no line, each as its run record notes
// it: { findings_missing: {head, round}, verdict: {p0, p1, p2} } for a verdict marker (with the `reviewer`
// where the worker said it, and carried true in `verdict` on a targeted one), or
// { findings_missing: {reviewer: 'self', stage: <n>} } for the n-th Stage 4b.
// `verdicts` are the markers seen, each {head, round, by, carried, p0, p1, p2}, and `stages[n - 1]` the rounds of
// the n-th Stage 4b, each {head, round}.
// A round's line is the first the worker said, else the last its own verdict.mjs calls printed for it, which
// counts the fixes marked since an earlier one; no other tool result is read, so a file or a grep that quotes
// a marker is not a round. A said line keeps the review_run and fingerprint of the printed one it repeats.
// `spans` maps each line's roundKey to {from, at}, epoch ms: when the round's stage began, or the line before
// it there, and when its own line was first printed, or, where verdict.mjs printed it, when it was last
// printed or first said with no other line or stage between. A self-review line first printed after its
// Stage 4b was left runs from that stage's start, or its last line, or has no span (`from` NaN) where another
// round's line came between.
export function reviewRounds(logText) {
  const spans = new Map();
  let stage = null;
  let from = -Infinity;
  const lines = [];
  const unreadable = [];
  const verdicts = [];
  const missing = [];
  const stages = [];
  const printed = new Set(); // the lines only a tool result holds so far
  // The Stage 4b being worked: {n, rounds, skipped, from, owed}, `from` when it or its last line came, and
  // `owed` whether a round in it has no line yet.
  let open = null;
  let doneSkipped = false; // an AUTOPILOT_DONE saying review=SKIPPED: its Stage 4b ran no round
  const unfinished = []; // each Stage 4b left owing a line, and how many lines preceded its end
  const close = () => { if (open?.owed) unfinished.push({ ...open, after: lines.length }); open = null; };
  const inStage = ({ head, round }) => { if (open && !open.rounds.some((r) => r.head === head && r.round === round)) open.rounds.push({ head, round }); };
  const { said, times, tools } = readLog(logText, runsVerdict);
  for (const [i, text] of said.entries()) {
    const tool = tools.has(i);
    const events = [
      ...[...text.matchAll(MARKER)].map((m) => ({ at: m.index, kind: m[1], value: m[2] })),
      ...[...text.matchAll(VERDICT)].map((m, i, all) => ({ at: m.index, kind: 'verdict', head: m[1], counts: pairs(m[2]), round: Number(m[3]), carried: isTargeted(text.slice(m.index, all[i + 1]?.index)) })),
      ...[...text.matchAll(SKIPPED)].map((m) => ({ at: m.index, kind: 'skipped' })),
    ].filter((e) => !tool || e.kind === 'verdict' || e.kind === 'AUTOPILOT_FINDINGS').sort((a, b) => a.at - b.at);
    for (const e of events) {
      if (e.kind === 'AUTOPILOT_STAGE') {
        const is4b = /^4b\b/i.test(e.value.trim());
        if (is4b && !open) { open = { n: stages.length + 1, rounds: [], skipped: false, from: times[i], owed: true }; stages.push(open.rounds); }
        else if (!is4b) close();
        // A stage marker printed again does not start the stage again.
        const next = e.value.trim().split(/\s+/)[0].toLowerCase();
        if (next !== stage) [stage, from] = [next, times[i]];
      } else if (e.kind === 'skipped') { if (open) open.skipped = true; }
      else if (e.kind === 'AUTOPILOT_DONE') {
        if (/\breview=SKIPPED\b/i.test(e.value)) doneSkipped = true;
        close();
      } else if (e.kind === 'AUTOPILOT_FINDINGS') {
        const p = parseFindings(e.value);
        if (!p.ok) { if (!tool && !unreadable.some((u) => u.raw === e.value)) unreadable.push({ why: p.why, raw: e.value }); continue; }
        // A line repeats an earlier one of its review: the same review_run, or either names none.
        const repeats = (l) => lineKey(l) === lineKey(p.line) && (!l.review_run || !p.line.review_run || l.review_run === p.line.review_run);
        const at = lines.findLastIndex((l) => printed.has(l) && repeats(l));
        const line = at >= 0 ? { ...lines[at], ...p.line } : p.line;
        const span = spans.get(roundKey(line));
        if (!span) {
          const left = !open && line.reviewer === 'self' ? unfinished.findLast((s) => !lines.slice(s.after).some((l) => l.reviewer === 'self')) : null;
          if (left) from = left.after === lines.length ? left.from : NaN;
          spans.set(roundKey(line), { from, at: times[i] });
          from = times[i];
        } else if (at >= 0 && from === span.at) from = span.at = times[i];
        if (at >= 0) lines[at] = line;
        else if (!tool || !lines.some(repeats)) lines.push(line);
        if (tool) printed.add(line);
        for (const v of verdicts) if (v.by === line.reviewer && sameRound(line, v)) v.lined = true;
        inStage(line);
        if (open) Object.assign(open, { from, owed: false });
      } else if (e.kind === 'verdict') {
        // A verdict first seen in a Stage 4b is the self-review's; anywhere else it is a PR review's, or the
        // self-review's posted again where the counts are the same. One counted afresh replaces its earlier
        // counts, and a line printed before it does not stand for it.
        const by = open ? 'self' : 'pr';
        // A count the marker does not give is left undefined, which agrees with no line.
        const [p0, p1, p2] = ['p0', 'p1', 'p2'].map((k) => (/^\d+$/.test(e.counts[k] ?? '') ? Number(e.counts[k]) : undefined));
        const counts = { p0, p1, p2 };
        let v = verdicts.find((x) => x.head === e.head && x.round === e.round && (x.by === by || sameCounts(x, counts)));
        if (!v) verdicts.push(v = { head: e.head, round: e.round, by, said: false, lined: false, carried: false });
        else if (!sameCounts(v, counts)) v.lined = false;
        v.said ||= !tool;
        v.carried ||= e.carried;
        Object.assign(v, counts);
        inStage(v);
        if (open && !v.lined) open.owed ||= stillMissing(lines, { head: v.head, round: v.round }, v);
      }
    }
  }
  // A self-review line printed just after the stage moved on still belongs to that Stage 4b.
  for (const s of unfinished) {
    if (s.rounds.length || s.skipped || doneSkipped) continue;
    if (!lines.slice(s.after).some((l) => l.reviewer === 'self')) missing.push({ findings_missing: { reviewer: 'self', stage: s.n } });
  }
  // A line its reviewer printed after the verdict is its round's, and so is one of the same counts whichever
  // reviewer it names: a review of an open PR can run in a Stage 4b.
  for (const { head, round, by, said, lined, carried, p0, p1, p2 } of verdicts) {
    const verdict = { p0, p1, p2, ...(carried ? { carried } : {}) };
    if (!lined && stillMissing(lines, { head, round }, verdict)) missing.push({ findings_missing: { head, round, ...(said ? { reviewer: by } : {}) }, verdict });
  }
  return { lines, unreadable, missing, verdicts, stages, spans };
}

export const readJsonl = (path) => {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
};
export const lineKey = (l) => `${l.reviewer}|${l.head}|${l.round}`;
// One round however often its line is printed: lineKey, and its review's id where the line holds one.
export const roundKey = (l) => `${lineKey(l)}|${l.review_run ?? ''}`;
// Ticket `key`'s review rounds in `state`, each once: its findings lines but those recordCarry wrote, as
// no round ran there, then its repeats. A line known by its marker alone names no review, so a repeat with
// its counts is that same round, printed later.
export function roundRows(state, key) {
  const repeats = readJsonl(runsPath(state, key)).filter((r) => r?.round_repeat).map(({ round_repeat: line, ...r }) => ({ ...r, ...line }));
  return [
    ...readJsonl(findingsPath(state, key)).filter((l) => l?.head && !l.from
      && !(l.source === 'verdict' && repeats.some((r) => lineKey(r) === lineKey(l) && sameCounts(r, l)))),
    ...repeats,
  ];
}
// Where each next line of ticket `key` is recorded, asked one line at a time: 'findings' for the first of its
// reviewer, head and round (one recordCarry wrote is no round, so it holds none), 'repeat' for another
// review_run's there, which goes in the run record, or null for a round already held.
export function roundPlacer(state, key) {
  const firsts = new Set(readJsonl(findingsPath(state, key)).filter((l) => l?.head && !l.from).map(lineKey));
  const held = new Set(roundRows(state, key).map(roundKey));
  return (line) => {
    if (held.has(roundKey(line))) return null;
    held.add(roundKey(line));
    if (firsts.has(lineKey(line))) return line.review_run ? 'repeat' : null;
    firsts.add(lineKey(line));
    return 'findings';
  };
}
// Whether line `l` is at the head and round of `m`, and not one recordCarry wrote.
const sameRound = (l, m) => !!l && !l.from && l.round === m.round && m.head.startsWith(String(l.head));
// Whether a round noted missing (a note's findings_missing, `m`, and its `verdict` counts where it has
// them) is still missing given the `recorded` lines: a Stage 4b with no line always is, and a verdict is
// until a line at its head and round is recorded, by the same reviewer where the note names one and with
// the same P0 and P1 counts where it holds them.
const stillMissing = (recorded, m, verdict = null) => !m?.head
  || !recorded.some((l) => sameRound(l, m) && (!m.reviewer || l.reviewer === m.reviewer) && (!verdict || sameCounts(l, verdict)));
// The flag a run record's note holds, a findings_missing or findings_unreadable one, or undefined.
const flagOf = (n) => n?.findings_missing ?? n?.findings_unreadable;
// What makes a note one of its run's: its flag, and its verdict's counts where it holds them.
export const noteKey = (n) => JSON.stringify([n.run ?? null, flagOf(n) ?? n.findings_recovered?.flag, n.verdict ?? null]);
// The round a note is of, as far as it says: its own, or the one an unreadable line names. {} with neither.
export function flaggedRound(n) {
  if (n.findings_missing) return n.findings_missing;
  const raw = String(n.findings_unreadable?.raw ?? '');
  const head = /"head"\s*:\s*"([0-9a-f]{7,40})"/.exec(raw)?.[1];
  const round = /"round"\s*:\s*(\d+)/.exec(raw)?.[1];
  const reviewer = /"reviewer"\s*:\s*"(self|pr|audit)"/.exec(raw)?.[1];
  return head && round ? { head, round: Number(round), ...(reviewer ? { reviewer } : {}) } : {};
}
// The `notes` of a run record whose round is still missing or unreadable given the `recorded` lines. A
// note findings-backfill.mjs matched to its rounds (a findings_recovered record: the flag, its run and
// those rounds) is settled only while each of those rounds has its line. The backfill and the levers
// evaluation both read a ticket's gaps through this.
export function openGaps(notes, recorded) {
  const matched = new Map(notes.filter((n) => n?.findings_recovered?.rounds?.length).map((n) => [noteKey(n), n.findings_recovered.rounds]));
  return notes.filter((n) => flagOf(n) && stillMissing(recorded, flaggedRound(n), n.verdict)
    && (matched.get(noteKey(n)) ?? [null]).some((r) => stillMissing(recorded, r)));
}

// Ticket `key`'s latest PR review line (reviewer pr, not one recordCarry wrote), or null: the findings
// the cloud cap compares between cloud and local tickets (cloud-cap.mjs). The backfill appends older
// rounds last, so its lines count only where there is no other.
export function latestPrFindings(state, key) {
  const pr = readJsonl(findingsPath(state, key)).filter((l) => l?.reviewer === 'pr' && !l.from);
  return pr.filter((l) => !l.backfilled).pop() ?? pr.pop() ?? null;
}

// Records what one worker log shows: its rounds' lines in the findings file and its missing or
// unreadable ones in the run record, each once however often the log is read. Never throws: a
// record that cannot be written never stops a pass. Returns {added, missing, unreadable}.
export function recordFindings(state, key, log, run = null, at = new Date().toISOString()) {
  try {
    const text = readFileSync(log, 'utf8');
    const { lines, unreadable, missing, verdicts } = reviewRounds(text);
    const usage = seatUsage(text);
    // Each finder seat's tokens, from its review's calls in this log; null where none were found there.
    for (const l of lines) {
      if (!l.seats) continue;
      const of = l.review_run ? usage.get(l.review_run) : null;
      l.seats = l.seats.map((s) => ({ ...s, ...Object.fromEntries(['input', 'output', ...SEAT_CACHE].map((k) => [k, of?.get(s.role)?.[k] ?? (k === 'model' ? s.model : null) ?? null])) }));
    }
    mkdirSync(join(state, 'workers'), { recursive: true });
    const path = findingsPath(state, key);
    const recorded = readJsonl(path);
    // A verdict whose round an earlier log already recorded has its line, and one with no P0 or P1 is
    // recorded from its marker. One with either stays missing, for the backfill to read its fuller record.
    const lost = [];
    for (const m of missing.filter((x) => stillMissing(recorded, x.findings_missing, x.verdict))) {
      const { head, round } = m.findings_missing;
      const v = m.verdict && sameCounts(m.verdict, { p0: 0, p1: 0 }) ? verdicts.find((x) => x.head === head && x.round === round && sameCounts(x, m.verdict)) : null;
      const line = v && verdictLine(v, v.by);
      if (line) lines.push(line); else lost.push(m);
    }
    const placeOf = roundPlacer(state, key);
    const placed = lines.map((line) => ({ line, place: placeOf(line) }));
    const added = placed.filter((x) => x.place === 'findings').map((x) => x.line);
    const repeats = placed.filter((x) => x.place === 'repeat').map((x) => x.line);
    if (added.length) appendFileSync(path, added.map((l) => `${JSON.stringify({ ticket: key, ...l, run, at })}\n`).join(''));
    const runs = runsPath(state, key);
    const noted = new Set(readJsonl(runs).filter((r) => r.findings_missing || r.findings_unreadable).map(noteKey));
    const notes = [
      ...lost.map((m) => ({ at, ticket: key, run, ...m })),
      ...unreadable.map((u) => ({ at, ticket: key, run, findings_unreadable: u })),
    ].filter((n) => !noted.has(noteKey(n)) && noted.add(noteKey(n)));
    notes.push(...repeats.map((l) => ({ at, ticket: key, run, round_repeat: l })));
    if (notes.length) appendFileSync(runs, notes.map((n) => `${JSON.stringify(n)}\n`).join(''));
    return { added, missing: lost, unreadable };
  } catch {
    return { added: [], missing: [], unreadable: [] };
  }
}

// Records a desk-review verdict the pass carried from an older head to `head` with no round run there
// (undraft.mjs reviewCarries) from commit `from`: one pr line at `head` with the counts of the latest
// verdict `handle` posted among the PR's `reviews` (gh pr view --json reviews; anything but a verdict
// posted on `from` writes nothing), fixed 0, carried true, refuter_vendor null (nothing was refuted at
// this head) and `from`. Once per head and round, however many passes read the carry. Never throws;
// returns the line added, or null.
export function recordCarry(state, key, { head, from, reviews, handle }, at = new Date().toISOString()) {
  try {
    const verdict = latestReview(reviews, handle)?.verdict;
    if (!from || verdict?.sha !== from || !head || head === from) return null;
    const counted = markerLine({ ...verdict, head }, 'pr', true);
    if (!counted) return null;
    mkdirSync(join(state, 'workers'), { recursive: true });
    const path = findingsPath(state, key);
    if (readJsonl(path).some((l) => lineKey(l) === lineKey(counted))) return null;
    const line = { ticket: key, ...counted, from: verdict.sha, run: null, at };
    appendFileSync(path, `${JSON.stringify(line)}\n`);
    return line;
  } catch {
    return null;
  }
}
