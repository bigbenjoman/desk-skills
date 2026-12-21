// One JSON line per pass in <state>/pass-decisions.jsonl: for each ticket the pass considered (its
// eligible tickets), whether it started and the one reason it did not, beside passes.jsonl's counts.
// decisions.jsonl is the check-in digest's log of calls taken, so these lines keep a file of their own.
//
// A line:
//   at, repo, batch          the pass's start, slug and batch (null: the standing batch)
//   candidates [{ key, kind, verdict, reason[, hold] }]
//            kind     how it would start: new, fix, resume or handoff (launchKind)
//            verdict  started, refused (the pass tried and the start failed), held (it waits for a later
//                     pass) or skipped (no start was due: shipped, handed away, parked with a question)
//            reason   one of REASONS; `unknown` carries the hold's own text as `hold`, cut to HOLD_CHARS
//   rooms { machine, repo, memory }   the free worker slots each limit left as the pass counted them, as
//            numbers (null where the limit sets none); only on a pass with eligible tickets and no start
//   binding  the reason code of the limit that bound that pass, else null; an unmatched hold is `unknown`,
//            its text as `binding_hold`
//   counts { blocked, parked, open_pr }   tickets behind a dependency, parked for a person, and done
//            with their PR still open
//
// A line holds keys, codes and numbers only: no ticket prose, prompt text, email address or key. The
// one free text, an unmatched hold's, is scrubbed of anything that reads as an address or a secret.
import { clipText } from './cut-text.mjs';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const decisionsPath = (state) => join(state, 'pass-decisions.jsonl');

export const VERDICTS = ['started', 'refused', 'held', 'skipped'];
export const REASONS = [
  // started
  'started',
  // what holds every spawn on this computer
  'usage', 'pacing', 'memory', 'lock', 'maintenance', 'budget', 'config', 'health', 'grant', 'timed-hold', 'github-budget', 'base', 'environment',
  // the slots
  'slots', 'machine-cap', 'repo-cap', 'cloud-slots', 'soft-deadline',
  // one ticket's own
  'priority', 'collision', 'worktree', 'preview-build', 'test-lock', 'upload', 'fix-try-stale', 'archive-wait', 'database', 'origin',
  'read-repos', 'no-login', 'preflight', 'spawn-refused', 'setup-failed', 'not-recorded', 'shipped', 'handed-away', 'question',
  'unknown',
];
export const HOLD_CHARS = 120;

// How a ticket would start, as the spawn loop reads it.
export const launchKind = ({ resume = false, handoff = false, fix = false } = {}) => (resume ? 'resume' : handoff ? 'handoff' : fix ? 'fix' : 'new');

// The hold texts that hold every spawn (pass/eligibility.mjs holdOf, the pass's own), by code. A text
// none matches is `unknown`, never slots or another code.
const HOLD_CODES = [
  [/7-day usage ahead of pace|usage-pacing|pacing/i, 'pacing'],
  [/usage limit/i, 'usage'],
  [/maintenance window/i, 'maintenance'],
  [/batch budget/i, 'budget'],
  [/config §3b/i, 'config'],
  [/health check/i, 'health'],
  [/config §3 /i, 'grant'],
  [/timed spawn hold/i, 'timed-hold'],
  [/github|api budget|rate limit/i, 'github-budget'],
  [/memory|swap|\bharm\b/i, 'memory'],
];

// Free text scrubbed for a record: an email address, a URL's credentials, or a token that reads as a key
// is replaced, and the rest cut to `n` characters.
const SECRET = /\b(?:sk-[\w-]{8,}|whsec_\w+|xox[abp]-[\w-]+|AKIA[0-9A-Z]{12,}|gh[pousr]_\w{20,}|eyJ[\w-]{10,}\.[\w-]+\.[\w-]+|[A-Fa-f0-9]{32,}|[A-Za-z0-9+/_-]{40,})\b/g;
export function scrub(text, n = HOLD_CHARS) {
  const s = String(text ?? '')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/\/\/[^/\s:@]+:[^/\s@]+@/g, '//<credentials>@')
    .replace(SECRET, '<key>')
    .replace(/\s+/g, ' ')
    .trim();
  return clipText(s, n);
}

// The code of a hold's text: { reason } for one it matches, else { reason: 'unknown', hold: the text }.
export function holdCode(text) {
  const s = String(text ?? '');
  const hit = HOLD_CODES.find(([re]) => re.test(s));
  return hit ? { reason: hit[1] } : { reason: 'unknown', hold: scrub(s) };
}

// A skip verdict's `why` (pass/spawn-loop.mjs) as a code, through its words: the loop's whys are fixed
// sentences, and one not listed here is `unknown` with its text.
const WHY_CODES = [
  [/per-file budget/, 'collision'],
  [/fix try ended with no worker/, 'fix-try-stale'],
  [/local database/, 'database'],
  [/origin did not answer/, 'origin'],
  [/worktree is in use/, 'worktree'],
  [/test-lock queue/, 'test-lock'],
  [/upload/, 'upload'],
  [/read-only repo/, 'read-repos'],
  [/no login/, 'no-login'],
  [/to be archived|archived/, 'archive-wait'],
  [/head could not be read/, 'archive-wait'],
  [/cloud/, 'cloud-slots'],
  [/local slot|slot/, 'slots'],
];
export function whyCode(why) {
  if (why == null || why === '') return { reason: 'unknown', hold: 'the spawn loop gave no reason' };
  const hit = WHY_CODES.find(([re]) => re.test(String(why)));
  return hit ? { reason: hit[1] } : { reason: 'unknown', hold: scrub(why) };
}

// The outcome of a local start after its `start` verdict (model-router-evidence.mjs launch outcomes), as
// a verdict and a code.
const LAUNCH = {
  spawned: ['started', 'started'],
  preflight_failed: ['refused', 'preflight'],
  spawn_refused: ['refused', 'spawn-refused'],
  memory_held: ['held', 'memory'],
  usage_limit: ['held', 'usage'],
  no_login: ['held', 'no-login'],
  not_recorded: ['held', 'not-recorded'],
};
export function launchOutcome(outcome) {
  const [verdict, reason] = LAUNCH[outcome] ?? ['held', 'unknown'];
  return { verdict, reason, ...(LAUNCH[outcome] ? {} : { hold: scrub(outcome) }) };
}

// A launch attempt (model-router-evidence.mjs launchAttempt) whose end also gives `note` its outcome,
// so every way a local start ends is recorded once. A throw in `note` never stops the end.
export const notingEnd = (launch, note) => ({
  ...launch,
  end: (outcome, rest) => { try { note(outcome); } catch { /* the record is best effort */ } return launch.end(outcome, rest); },
});

// The row of the spawn loop's verdict for a ticket (pass/spawn-loop.mjs decideSpawn): a skip by its
// `why`, one with its local slots spent (`full`) by `slots`, the code of what spent them ({ reason[, hold] },
// else `slots`), a start as started (a local one is written again once its outcome is known), the rest
// as skipped.
export function verdictRow(verdict, { slots = null } = {}) {
  const v = verdict ?? {};
  switch (v.type) {
    case 'start': return { verdict: 'started', reason: 'started' };
    case 'record-done': return { verdict: 'skipped', reason: 'shipped' };
    case 'hand-away': return { verdict: 'skipped', reason: 'handed-away' };
    case 'park-ask': return { verdict: 'skipped', reason: 'question' };
    case 'park': return { verdict: 'refused', reason: 'setup-failed' };
    case 'skip':
      if (v.full && v.cloud) return { verdict: 'held', reason: 'cloud-slots' };
      if (v.full) return { verdict: 'held', ...(slots ?? { reason: 'slots' }) };
      return { verdict: 'held', ...whyCode(v.why) };
    default: return { verdict: 'held', reason: 'unknown', hold: scrub(v.type ?? 'no verdict') };
  }
}

// One candidate row, with only the fields a record may hold.
export function row(key, kind, r) {
  const verdict = VERDICTS.includes(r?.verdict) ? r.verdict : 'held';
  const reason = REASONS.includes(r?.reason) ? r.reason : 'unknown';
  const hold = reason === 'unknown' ? scrub(r?.hold ?? (REASONS.includes(r?.reason) ? '' : r?.reason)) : null;
  return { key: String(key), kind, verdict, reason, ...(reason === 'unknown' ? { hold } : {}) };
}

const room = (n) => (Number.isFinite(n) ? Math.max(0, n) : null);
// The binding limit, given as a code or { reason[, hold] }: { binding } with `binding_hold` beside an unknown one.
function bindingOf(b) {
  if (b == null) return { binding: null };
  const r = typeof b === 'string' ? { reason: b } : b;
  if (REASONS.includes(r.reason) && r.reason !== 'unknown') return { binding: r.reason };
  return { binding: 'unknown', binding_hold: scrub(r.hold ?? r.reason) };
}

// The pass's line. `candidates` [{ key, kind, verdict, reason, hold? }] in the order considered;
// `rooms` { machine, repo, memory } and `binding` written only where it had candidates and started
// none; `tickets` the queue's tickets as the pass ends, counted for `counts` by `blocked(t)` and
// `parked(t)`.
export function passRecord({ at, repo, batch = null, candidates = [], rooms = {}, binding = null, tickets = [], blocked = () => false, parked = () => false }) {
  const rows = candidates.map((c) => row(c.key, c.kind, c));
  const idle = rows.length > 0 && !rows.some((r) => r.verdict === 'started');
  const counts = { blocked: 0, parked: 0, open_pr: 0 };
  for (const t of tickets) {
    if (blocked(t)) counts.blocked += 1;
    else if (parked(t)) counts.parked += 1;
    if (t?.state === 'done' && t.result?.pr != null && !t.merged_at) counts.open_pr += 1;
  }
  return {
    at, repo, batch, candidates: rows,
    ...(idle ? { rooms: { machine: room(rooms.machine), repo: room(rooms.repo), memory: room(rooms.memory) }, ...bindingOf(binding) } : {}),
    counts,
  };
}

// Appends the pass's line, built by `build()`: {ok} or {ok: false, why}. Neither a throw in `build` nor
// a file that cannot be written reaches the pass.
export function appendPassDecisions(state, build, { append = appendFileSync } = {}) {
  try {
    const line = typeof build === 'function' ? build() : build;
    mkdirSync(state, { recursive: true });
    append(decisionsPath(state), `${JSON.stringify(line)}\n`);
    return { ok: true };
  } catch (e) { return { ok: false, why: String(e?.message ?? e).split('\n')[0] }; }
}
