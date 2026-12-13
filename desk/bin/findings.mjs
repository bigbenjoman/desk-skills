// The review findings log: one JSON line per review round in <state>/workers/<KEY>.findings.jsonl,
// for the levers evaluation to compare review quality between arms without reading any prose:
//
//   {"ticket", "round", "reviewer": "self"|"pr"|"audit", "head", "p0", "p1", "p2", "fixed",
//    "carried", "refuter_vendor", "codex", "run", "at"}, and "from" on a line recordCarry wrote; "codex"
//    is {"runs", "p0_p1", "unique", "confirmed"}, the codex seat's figures, on a line that printed them;
//    and "shadow_confirmed" and "shadow_missed" on a round that ran review seats in shadow
//
// A round's counts come only from the `AUTOPILOT_FINDINGS: <json>` line the reviewer printed, which
// desk-review's `verdict.mjs --findings` computes from the round's results file. A round the worker
// shows ending without one (a verdict marker it printed with no line for that head and round, or a
// Stage 4b it left with no line at all) writes no line: it goes in the ticket's run record,
// <state>/workers/<KEY>.runs.jsonl, as findings_missing, so a gap is never read as a clean round. A
// verdict whose line some earlier log already recorded is not missing. A Stage 4b the worker stated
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
import { inputsHash } from './not-now.mjs';
import { latestReview } from './undraft.mjs';

const REVIEWERS = ['self', 'pr', 'audit'];
const COUNTS = ['p0', 'p1', 'p2', 'fixed'];
const REFUTERS = ['claude', 'codex', 'mixed'];
// The codex seat's figures on a line (verdict.mjs tally's codexSeat): whether it ran (0 or 1), its
// confirmed P0 and P1 findings, its confirmed findings no other seat raised, and every confirmed finding.
const CODEX_SEAT = ['runs', 'p0_p1', 'unique', 'confirmed'];
// The verdict marker desk-review posts; its own fields are fixed by verdict.mjs render.
const VERDICT = /<!-- desk-review:verdict v=1 sha=([0-9a-f]{40}) [^>]*?\bround=(\d+) -->/g;
// A Stage 4b stated as a skip (desk-ticket's SELF-REVIEW block): no review round ran.
const SKIPPED = /\bSELF-REVIEW skipped\b/g;

export const findingsPath = (state, key) => join(state, 'workers', `${key}.findings.jsonl`);
export const runsPath = (state, key) => join(state, 'workers', `${key}.runs.jsonl`);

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

// One printed line: {ok: true, line} or {ok: false, why}.
export function parseFindings(raw) {
  let d;
  try { d = JSON.parse(String(raw ?? '').trim()); } catch { return { ok: false, why: 'not JSON' }; }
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
  const { round, reviewer, head, p0, p1, p2, fixed, carried } = d;
  const fingerprint = readFingerprint(d.fingerprint, head);
  const review = /^[A-Za-z0-9-]{1,100}$/.test(String(d.review_run ?? '')) ? d.review_run : null;
  return { ok: true, line: { round, reviewer, head, p0, p1, p2, fixed, carried, refuter_vendor: d.refuter_vendor ?? null, ...(codex ? { codex } : {}),
    ...(shadow ? { shadow_confirmed: d.shadow_confirmed, shadow_missed: d.shadow_missed } : {}), ...(review ? { review_run: review } : {}), ...(fingerprint ? { fingerprint } : {}) } };
}

// What a worker log's own words show of its review rounds, in order: `lines` it printed, `unreadable`
// [{why, raw}] it printed that do not read, and `missing` rounds that ended with no line, each
// {head, round, reviewer} for a verdict marker or {reviewer: 'self', stage: <n>} for the n-th Stage 4b.
// `spans` maps each line's roundKey to {from, at}, epoch ms: when the round's stage began, or the line before
// it there, and when its own line was first printed. A self-review line printed after its Stage 4b was left
// runs from that stage's start, or its last line, or has no span (`from` NaN) where another round's line came between.
export function reviewRounds(logText) {
  const spans = new Map();
  let stage = null;
  let from = -Infinity;
  const lines = [];
  const unreadable = [];
  const verdicts = [];
  const missing = [];
  let stage4b = 0;
  // The Stage 4b being worked: {n, rounds, skipped, from, owed}, `from` when it or its last line came, and
  // `owed` whether a round in it has no line yet.
  let open = null;
  let doneSkipped = false; // an AUTOPILOT_DONE saying review=SKIPPED: its Stage 4b ran no round
  const unfinished = []; // each Stage 4b left owing a line, and how many lines preceded its end
  const close = () => { if (open?.owed) unfinished.push({ ...open, after: lines.length }); open = null; };
  const { said, times } = readLog(logText);
  for (const [i, text] of said.entries()) {
    const events = [
      ...[...text.matchAll(MARKER)].map((m) => ({ at: m.index, kind: m[1], value: m[2] })),
      ...[...text.matchAll(VERDICT)].map((m) => ({ at: m.index, kind: 'verdict', head: m[1], round: Number(m[2]) })),
      ...[...text.matchAll(SKIPPED)].map((m) => ({ at: m.index, kind: 'skipped' })),
    ].sort((a, b) => a.at - b.at);
    for (const e of events) {
      if (e.kind === 'AUTOPILOT_STAGE') {
        const is4b = /^4b\b/i.test(e.value.trim());
        if (is4b && !open) open = { n: ++stage4b, rounds: 0, skipped: false, from: times[i], owed: true };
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
        if (!p.ok) { if (!unreadable.some((u) => u.raw === e.value)) unreadable.push({ why: p.why, raw: e.value }); continue; }
        if (!spans.has(roundKey(p.line))) {
          const left = !open && p.line.reviewer === 'self' ? unfinished.findLast((s) => !lines.slice(s.after).some((l) => l.reviewer === 'self')) : null;
          if (left) from = left.after === lines.length ? left.from : NaN;
          spans.set(roundKey(p.line), { from, at: times[i] });
          from = times[i];
        }
        lines.push(p.line);
        if (open) Object.assign(open, { rounds: open.rounds + 1, from, owed: false });
      } else if (e.kind === 'verdict') {
        // A verdict first printed in a Stage 4b is the self-review's; anywhere else it is a PR review's.
        if (!verdicts.some((v) => v.head === e.head && v.round === e.round)) verdicts.push({ head: e.head, round: e.round, reviewer: open ? 'self' : 'pr' });
        if (open) Object.assign(open, { rounds: open.rounds + 1, owed: open.owed || stillMissing(lines, e) });
      }
    }
  }
  // A self-review line printed just after the stage moved on still belongs to that Stage 4b.
  for (const s of unfinished) {
    if (s.rounds || s.skipped || doneSkipped) continue;
    if (!lines.slice(s.after).some((l) => l.reviewer === 'self')) missing.push({ reviewer: 'self', stage: s.n });
  }
  for (const v of verdicts) if (stillMissing(lines, v)) missing.push(v);
  return { lines, unreadable, missing, spans };
}

const readJsonl = (path) => {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
};
const lineKey = (l) => `${l.reviewer}|${l.head}|${l.round}`;
// One round however often its line is printed: lineKey, and its review's id where the line holds one.
export const roundKey = (l) => `${lineKey(l)}|${l.review_run ?? ''}`;
// Ticket `key`'s review rounds in `state`, each once: its findings lines but those recordCarry wrote, as
// no round ran there, then its repeats.
export function roundRows(state, key) {
  return [
    ...readJsonl(findingsPath(state, key)).filter((l) => l?.head && !l.from),
    ...readJsonl(runsPath(state, key)).filter((r) => r?.round_repeat).map(({ round_repeat: line, ...r }) => ({ ...r, ...line })),
  ];
}
// Whether a round noted missing (reviewRounds' `missing`) is still missing given the `recorded` lines:
// a Stage 4b with no line always is, and a verdict is until a line at its head and round, by the same
// reviewer where the note names one, is recorded (not one recordCarry wrote): a self-review and a PR
// review can both run round 1 at one head. The recorder and the levers evaluation both read a gap
// through this.
export const stillMissing = (recorded, m) => !m?.head || !recorded.some((l) => l && !l.from && l.round === m.round
  && m.head.startsWith(String(l.head)) && (!m.reviewer || l.reviewer === m.reviewer));
const noteKey = (n) => JSON.stringify([n.run ?? null, n.findings_missing ?? n.findings_unreadable]);

// Ticket `key`'s latest PR review line (reviewer pr, not one recordCarry wrote), or null: the findings
// the cloud cap compares between cloud and local tickets (cloud-cap.mjs).
export function latestPrFindings(state, key) {
  return readJsonl(findingsPath(state, key)).filter((l) => l?.reviewer === 'pr' && !l.from).pop() ?? null;
}

// Records what one worker log shows: its rounds' lines in the findings file and its missing or
// unreadable ones in the run record, each once however often the log is read. Never throws: a
// record that cannot be written never stops a pass. Returns {added, missing, unreadable}.
export function recordFindings(state, key, log, run = null, at = new Date().toISOString()) {
  try {
    const { lines, unreadable, missing } = reviewRounds(readFileSync(log, 'utf8'));
    mkdirSync(join(state, 'workers'), { recursive: true });
    const path = findingsPath(state, key);
    const recorded = readJsonl(path);
    const seen = new Set(recorded.map(lineKey));
    const held = new Set(roundRows(state, key).map(roundKey));
    const fresh = lines.filter((l) => !held.has(roundKey(l)) && held.add(roundKey(l)));
    const added = fresh.filter((l) => !seen.has(lineKey(l)) && seen.add(lineKey(l)));
    // The rounds of another review_run whose reviewer, head and round an earlier one already holds.
    const repeats = fresh.filter((l) => l.review_run && !added.includes(l));
    if (added.length) appendFileSync(path, added.map((l) => `${JSON.stringify({ ticket: key, ...l, run, at })}\n`).join(''));
    // A verdict whose round an earlier log already recorded has its line.
    const lost = missing.filter((m) => stillMissing(recorded, m));
    const runs = runsPath(state, key);
    const noted = new Set(readJsonl(runs).filter((r) => r.findings_missing || r.findings_unreadable).map(noteKey));
    const notes = [
      ...lost.map((m) => ({ at, ticket: key, run, findings_missing: m })),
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
    const p = parseFindings(JSON.stringify({ round: Number(verdict.round), reviewer: 'pr', head, p0: Number(verdict.p0), p1: Number(verdict.p1),
      p2: Number(verdict.p2), fixed: 0, carried: true, refuter_vendor: null }));
    if (!p.ok) return null;
    mkdirSync(join(state, 'workers'), { recursive: true });
    const path = findingsPath(state, key);
    if (readJsonl(path).some((l) => lineKey(l) === lineKey(p.line))) return null;
    const line = { ticket: key, ...p.line, from: verdict.sha, run: null, at };
    appendFileSync(path, `${JSON.stringify(line)}\n`);
    return line;
  } catch {
    return null;
  }
}
