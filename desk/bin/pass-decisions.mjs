// One JSON line per pass in <state>/pass-decisions.jsonl: for each ticket the pass considered (its
// eligible tickets), whether it started and the one reason it did not, beside passes.jsonl's counts.
// decisions.jsonl is the check-in digest's log of calls taken, so these lines keep a file of their own.
//
// A line:
//   at, repo, batch          the pass's start, slug and batch (null: the standing batch)
//   next_pass_at             when the supervisor's next pass is due; absent where a session runs them
//   candidates [{ key, kind, verdict, reason[, hold][, login, vendor], stage[, pool][, stage_wait] }]
//            kind     how it would start: new, fix, resume or handoff (launchKind)
//            verdict  started, refused (the pass tried and the start failed), held (it waits for a later
//                     pass) or skipped (no start was due: shipped, handed away, parked with a question)
//            reason   one of REASONS; `unknown` carries the hold's own text as `hold`, cut to HOLD_CHARS
//            login    on a started one, the name of the subscription it started on, and `vendor` whose:
//                     claude, or a vendor word of machine.mjs FALLBACK_VENDORS (go, codex, vercel-token-pass)
//            stage    the stage its next session starts at, or `fix` for a fix try (nextStage)
//            pool     on one not started, { login, vendor }: the subscription its next session draws on
//            stage_wait  on one not started, what of its stage keeps it off the fallback order, one of
//                     limit-chain.mjs STAGE_WAITS; only on a pass whose order named a vendor
//   usage    only on a pass a usage limit held starts on, the limit and the reading the hold stood on:
//            { login, vendor, window, limit?, pct, resets_at, reading_age_s } (pass/hold-reading.mjs holdUsage)
//   fallback only on a pass that consulted the fallback order: { decision: none, hold or a vendor,
//            skipped: [{ vendor, reason }] }, the reason one of limit-chain.mjs SKIP_REASONS
//   rooms { machine, repo, memory }   the free worker slots each limit left as the pass counted them, as
//            numbers (null where the limit sets none); only on a pass with eligible tickets and no start
//   binding  the reason code of the limit that bound that pass, else null; an unmatched hold is `unknown`,
//            its text as `binding_hold`
//   next_check { event, at }   on that pass, the first time one of its tickets may be looked at again
//            (next-activity.mjs nextActivities, which reads this line for Usage too)
//   counts { blocked, parked, open_pr }   tickets behind a dependency, parked for a person, and done
//            with their PR still open
//
// A line holds keys, codes, login names and numbers only: no ticket prose, prompt text, email address or
// key. A login's name (a folder's, so it can be an email) and the one free text, an unmatched hold's, go
// through desk-findings.mjs publicText first.
import { holdsKept, isHeld, parkKind, ticketFinished } from './batch-state.mjs';
import { readCheck } from './capacity-check.mjs';
import { clipText } from './cut-text.mjs';
import { publicText } from './desk-findings.mjs';
import { STAGE_ORDER, requeueStage } from './handoff.mjs';
import { FALLBACK_VENDORS, subVendor } from './machine.mjs';
import { decisionsPath, nextActivities } from './next-activity.mjs';
import { busyReason } from './pass-metrics.mjs';
import { PACE_HELD } from './pass/eligibility.mjs';
import { holdUsage } from './pass/hold-reading.mjs';
import { SKIP_REASONS, STAGE_WAITS } from './pass/limit-chain.mjs';
import { heldHoldOf } from './pass/report.mjs';
import { soonestLimit } from './pass/soonest-limit.mjs';
import { appendFileSync, mkdirSync } from 'node:fs';

export { decisionsPath };

export const VERDICTS = ['started', 'refused', 'held', 'skipped'];
export const REASONS = [
  // started
  'started',
  // what holds every spawn on this computer (the causes pass/report.mjs heldHoldOf reads, memory harm as memory)
  'usage', 'pacing', 'memory', 'load', 'lock', 'maintenance', 'budget', 'config', 'health', 'spawn-hold', 'pool', 'github-budget', 'base', 'environment',
  // the slots
  'slots', 'machine-cap', 'repo-cap', 'cloud-slots', 'soft-deadline',
  // one ticket's own
  'priority', 'collision', 'worktree', 'preview-build', 'test-lock', 'upload', 'fix-try-stale', 'archive', 'database', 'origin',
  'read-repos', 'no-login', 'login-hold', 'route-hold', 'preflight', 'spawn-refused', 'setup-failed', 'not-recorded', 'shipped', 'handed-away', 'question',
  'unknown',
];
export const HOLD_CHARS = 120;

// How a ticket would start, as the spawn loop reads it.
export const launchKind = ({ resume = false, handoff = false, fix = false } = {}) => (resume ? 'resume' : handoff ? 'handoff' : fix ? 'fix' : 'new');

// The stage ticket `t`'s next session starts at: a resume carries on at the stage its worker was on, any
// other at the one a requeue gives it (handoff.mjs requeueStage), else Stage 0. An unfinished fix try has
// its own task rather than a stage.
function nextStage(t, { resume = false } = {}) {
  if (t?.fix && !t.fix.finished) return 'fix';
  const at = resume ? /^\s*(4b|\d)\b/i.exec(String(t?.stage ?? ''))?.[1].toLowerCase() : null;
  return at ?? requeueStage(t)?.stage ?? '0';
}

// Free text made fit for a record (publicText: secrets, emails, links and paths taken out), on one line
// and cut to `n` characters.
export const scrub = (text, n = HOLD_CHARS) => clipText(publicText(text).replace(/\s+/g, ' ').trim(), n);

// The code of a hold that holds every spawn (pass/eligibility.mjs's words, as heldHoldOf reads them; the
// pacing hold by its own words, and memory by the words desk-q-model reads it by): { reason }, else
// { reason: 'unknown', hold: the text }, never slots or another code.
export function holdCode(text) {
  const s = String(text ?? '');
  const cause = s === PACE_HELD ? 'pacing' : /^memory( harm)?:/.test(s) ? 'memory' : heldHoldOf(s)?.cause;
  return REASONS.includes(cause) && cause !== 'unknown' ? { reason: cause } : { reason: 'unknown', hold: scrub(s) };
}

// A skip verdict's `why` (pass/spawn-loop.mjs) as a code, through its words: the loop's whys are fixed
// sentences, and one not listed here is `unknown` with its text.
const WHY_CODES = [
  // First, as it quotes the refusal, whose words may hold another's.
  [/^its route is held/, 'route-hold'],
  [/per-file budget/, 'collision'],
  [/fix try ended with no worker/, 'fix-try-stale'],
  [/local database/, 'database'],
  [/origin did not answer/, 'origin'],
  [/worktree is in use/, 'worktree'],
  [/test-lock queue/, 'test-lock'],
  [/upload/, 'upload'],
  [/read-only repo/, 'read-repos'],
  [/shared account/, 'pool'],
  [/no login/, 'no-login'],
  [/to be archived|archived/, 'archive'],
  [/head could not be read/, 'archive'],
  [/cloud/, 'cloud-slots'],
  [/local slot|slot/, 'slots'],
];
export function whyCode(why) {
  if (why == null || why === '') return { reason: 'unknown', hold: 'the spawn loop gave no reason' };
  const hit = WHY_CODES.find(([re]) => re.test(String(why)));
  return hit ? { reason: hit[1] } : { reason: 'unknown', hold: scrub(why) };
}

// The outcome of a start after its `start` verdict (model-router-evidence.mjs launch outcomes, and what
// pass/start-local.mjs resumeKilled, startFromCheckpoint and spawnHandoff return), as a verdict and a code.
const LAUNCH = {
  spawned: ['started', 'started'],
  preflight_failed: ['refused', 'preflight'],
  spawn_refused: ['refused', 'spawn-refused'],
  failed: ['refused', 'setup-failed'],
  parked: ['skipped', 'question'],
  memory_held: ['held', 'memory'],
  usage_limit: ['held', 'usage'],
  own_limit: ['held', 'usage'],
  pool_held: ['held', 'pool'],
  writer_held: ['held', 'worktree'],
  env_outage: ['held', 'environment'],
  route_held: ['held', 'route-hold'],
  no_login: ['held', 'no-login'],
  not_recorded: ['held', 'not-recorded'],
};
// The outcomes that held a ticket for its own account, branch or recorded provider's limit alone, or for its
// route, which another ticket may not be on, so the local slot its start took is the next ticket's.
const GIVES_SLOT_BACK = new Set(['pool_held', 'writer_held', 'own_limit', 'route_held']);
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
// else `slots`), a start as started (written again once its outcome is known), the rest as skipped. A
// worktree in use is coded by `busy`, the cause the pass held it for, as passes.jsonl's held_by is
// (pass-metrics.mjs busyReason).
export function verdictRow(verdict, { slots = null, busy = null } = {}) {
  const v = verdict ?? {};
  // A skip with no `why` whose worktree the pass held (its setup met a Desk conversation) is that hold.
  const byWhy = () => { const c = whyCode(v.why); return c.reason === 'worktree' || (!v.why && busy) ? { reason: busyReason(busy) } : c; };
  switch (v.type) {
    case 'start': return { verdict: 'started', reason: 'started' };
    case 'record-done': return { verdict: 'skipped', reason: 'shipped' };
    case 'hand-away': return { verdict: 'skipped', reason: 'handed-away' };
    case 'park-ask': return { verdict: 'skipped', reason: 'question' };
    case 'park': return { verdict: 'refused', reason: 'setup-failed' };
    case 'skip':
      if (v.full && v.cloud) return { verdict: 'held', reason: 'cloud-slots' };
      if (v.full) return { verdict: 'held', ...(slots ?? { reason: 'slots' }) };
      return { verdict: 'held', ...byWhy() };
    default: return { verdict: 'held', reason: 'unknown', hold: scrub(v.type ?? 'no verdict') };
  }
}

const VENDORS = ['claude', ...FALLBACK_VENDORS];
// A login by name, never by email.
const loginLabel = (name) => (name == null ? null : scrub(name));
// The subscription `l` codes on: the endpoint provider's or Codex one it holds as `go` or `codex`, else a
// Claude login. `name` names one that records no name of its own.
function poolOf(l, name = null) {
  const vendor = l?.go ? subVendor(l.go) : l?.codex ? 'codex' : 'claude';
  return { login: (l?.go ?? l?.codex ?? l)?.name ?? name, vendor };
}
// The subscription a started ticket `t` runs on, from what its start wrote to the queue: a cloud start's
// (`cloud`) in `cloud.login`, a local one's in `login`. `loginName(t)` names the Claude login of a row
// that records none, the pass's own.
const startedOn = (t, cloud, loginName) => poolOf(cloud ? t?.cloud?.login : t?.login, t ? loginName(t) : null);
// A pass-wide usage hold and the fallback order's decision, with only the fields a record may hold.
function usageOf(hold) {
  const u = holdUsage(hold);
  return u && { ...u, login: loginLabel(u.login), ...(u.limit ? { limit: scrub(u.limit) } : {}) };
}
const fallbackOf = (f) => ({ decision: [...VENDORS, 'hold'].includes(f.decision) ? f.decision : 'none',
  skipped: f.skipped.filter((s) => SKIP_REASONS.includes(s.reason)).map(({ vendor, reason }) => ({ vendor, reason })) });

// One candidate row, with only the fields a record may hold.
export function row(key, kind, r) {
  const verdict = VERDICTS.includes(r?.verdict) ? r.verdict : 'held';
  const reason = REASONS.includes(r?.reason) ? r.reason : 'unknown';
  const hold = reason === 'unknown' ? scrub(r?.hold ?? (REASONS.includes(r?.reason) ? '' : r?.reason)) : null;
  return { key: String(key), kind, verdict, reason, ...(reason === 'unknown' ? { hold } : {}),
    ...(verdict === 'started' && VENDORS.includes(r.vendor) ? { login: loginLabel(r.login), vendor: r.vendor } : {}),
    ...(STAGE_ORDER.includes(r?.stage) || r?.stage === 'fix' ? { stage: r.stage } : {}),
    ...(verdict !== 'started' && VENDORS.includes(r?.pool?.vendor) ? { pool: { login: loginLabel(r.pool.login), vendor: r.pool.vendor } } : {}),
    ...(verdict !== 'started' && STAGE_WAITS.includes(r?.stage_wait) ? { stage_wait: r.stage_wait } : {}) };
}

const room = (n) => (Number.isFinite(n) ? Math.max(0, n) : null);
// The binding limit, given as a code or { reason[, hold] }: { binding } with `binding_hold` beside an unknown one.
function bindingOf(b) {
  if (b == null) return { binding: null };
  const r = typeof b === 'string' ? { reason: b } : b;
  if (REASONS.includes(r.reason) && r.reason !== 'unknown') return { binding: r.reason };
  return { binding: 'unknown', binding_hold: scrub(r.hold ?? r.reason) };
}

// Waiting on a blocker: held behind one (a `hold` park), or parked at triage with holds kept beside the
// park. A stop, a date, an until or a capacity hold is neither this nor a person's park.
const onBlocker = (t) => (isHeld(t) ? parkKind(t) === 'hold' : holdsKept(t));

// The pass's line. `candidates` [{ key, kind, verdict, reason, hold? }] in the order considered;
// `rooms` { machine, repo, memory } and `binding` written only where it had candidates and started
// none; `tickets` the queue's tickets as the pass ends, counted for `counts`: on a blocker, parked for
// the person, and done with a PR not yet finished (batch-state.mjs ticketFinished). `usageHold` the limit
// that held every start with its reading (pass/hold-reading.mjs withReading), `fallback` limit-chain.mjs
// chainRecord's; each null where the pass had none. `limits` are the other subscriptions' limits it met, in
// that shape, one of which the line names where no `usageHold` does (pass/soonest-limit.mjs, which reads
// `kept`, the batch's capacity check). `everyMs` is the supervisor's pass interval, null where a session
// runs the passes.
export function passRecord({ at, repo, batch = null, candidates = [], rooms = {}, binding = null, tickets = [], usageHold = null, limits = [], kept = null, fallback = null, everyMs = null }) {
  const rows = candidates.map((c) => row(c.key, c.kind, c));
  const idle = rows.length > 0 && !rows.some((r) => r.verdict === 'started');
  const counts = { blocked: 0, parked: 0, open_pr: 0 };
  for (const t of tickets) {
    if (onBlocker(t)) counts.blocked += 1;
    else if (t?.state === 'parked' && !isHeld(t)) counts.parked += 1;
    if (t?.state === 'done' && t.result?.pr != null && !ticketFinished(t)) counts.open_pr += 1;
  }
  const head = { at, repo, batch, ...(everyMs ? { next_pass_at: new Date(Date.parse(at) + everyMs).toISOString() } : {}), candidates: rows };
  const usage = usageHold ? usageOf(usageHold) : soonestLimit(head, limits.map(usageOf), kept);
  const line = {
    ...head,
    ...(idle ? { rooms: { machine: room(rooms.machine), repo: room(rooms.repo), memory: room(rooms.memory) }, ...bindingOf(binding) } : {}),
    ...(usage ? { usage } : {}), ...(fallback ? { fallback: fallbackOf(fallback) } : {}),
    counts,
  };
  return idle ? { ...line, next_check: nextActivities(line, { now: Date.parse(at) }).next_check } : line;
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

// The pass's rows as its spawn loop decides them (pass.mjs), each candidate's last verdict by key, and
// the line written from them. The pass gives what only it knows, each read when a row is made:
//   resume(t), handoff(t)  what the ticket would resume or hand off from, if anything (its launch kind)
//   started(key)           whether the ticket was recorded running this pass (a cloud start returns nothing)
//   holds()                { spawnHeld, memory, maintenance, lock }: what holds every spawn this pass
//   rooms()                { machine, repo, memory, load }: the free worker slots each limit left, as
//                          counted (`load` the least of the load limit's and the room measured on the
//                          computer, Infinity while neither holds anything)
//   spawned()              the local starts so far, which the machine's and the repo's room are less
//   loginName(t)           the name of the Claude login a ticket whose row names none runs on
//   repoSub, repoLogin     what a fresh session draws on: the repo's subscription, and the Claude login of
//                          one that is neither OpenCode Go nor Codex
//   drawsOn(t)             the subscription a ticket's fresh session draws on where it is not the repo's
//                          (limit-chain-run.mjs offPinSub), or null
//   stageWait(t)           what of its stage keeps a ticket off the fallback order (limit-chain-run.mjs recordedWait)
export function decisionLog({ resume, handoff, started, holds, rooms, spawned, loginName = () => null, repoSub = null, repoLogin = null, drawsOn = () => null, stageWait = () => null }) {
  const rows = new Map();
  const kindOf = (t) => launchKind({ resume: !!resume(t), handoff: !!handoff(t), fix: !!(t.fix && !t.fix.finished) });
  const decided = (t, r) => { rows.set(t.key, { kind: kindOf(t), ...r }); };
  // What holds every spawn this pass, as a code, or null.
  const passWide = () => {
    const h = holds();
    return h.spawnHeld ? holdCode(h.spawnHeld) : h.memory ? { reason: 'memory' } : h.maintenance ? { reason: 'maintenance' } : h.lock ? { reason: 'lock' } : null;
  };
  // What spent a ticket's local slots: that hold, else the load limit's room, the machine's worker room or
  // the repo's less the pass's starts, else the memory reservations, else the batch's own slots.
  const slots = () => {
    const r = rooms(), n = spawned();
    return passWide() ?? { reason: r.load - n <= 0 ? 'load' : r.machine - n <= 0 ? 'machine-cap' : r.repo - n <= 0 ? 'repo-cap' : r.memory <= 0 ? 'memory' : 'slots' };
  };
  return {
    decided,
    // Takes back `t`'s row: a start ahead of its own stopped the loop, so it reads as not reached.
    undecided(t) { rows.delete(t.key); },
    // Why a start the loop gave `t` did not run, in words, or null where it ran or none was recorded.
    startLost(t) { const r = rows.get(t.key); return !r || r.verdict === 'started' ? null : `its start did not go through (${r.hold || r.reason})`; },
    // The spawn loop's verdict on `t`, `busy` the cause its worktree was held for. A skip that stops the
    // loop is recorded with the rest it left unreached, by `write`: -> whether it is that skip.
    verdict(t, v, busy) {
      const stop = v?.type === 'skip' && !!v.stop;
      if (!stop) decided(t, verdictRow(v, { slots: v?.full ? slots() : null, busy }));
      return stop;
    },
    // How a start ended (launchOutcome): a resume's or a handoff's return, or a local start's launch outcome.
    //   -> whether the slot it took goes back to the pass
    launched(t, outcome) { decided(t, launchOutcome(outcome)); return GIVES_SLOT_BACK.has(outcome); },
    // A cloud start returns nothing: it started where it was recorded running this pass.
    cloud(t) { decided(t, started(t.key) ? { ...launchOutcome('spawned'), cloud: true } : { verdict: 'held', reason: 'unknown', hold: 'its cloud start ended with no session started' }); },
    // A launch attempt whose end also records the start's outcome (notingEnd).
    noting(launch, t) { return notingEnd(launch, (o) => decided(t, launchOutcome(o))); },
    // Appends the pass's line: [] once written, else the one line saying it was not. `eligible` the
    // tickets it considered, `heldBack` those a collision held back, `spawnable` those the loop was given,
    // `loopStop` the code of what stopped the loop early, `outside` the code of what kept a ticket from the
    // loop (else the pass-wide hold, else `held`, its text), `full` whether the batch's own slots were spent.
    // `tickets` is the queue as the pass ends, whose rows name the login each start took. `slowStart`: new
    // work waited for a Codex login held after slow starts, which lifts by itself: a start on Codex it
    // stopped is `login-hold`, neither a usage limit nor a sign-in for the person. `waiting` are the tickets
    // left out of the eligible for their subscription's credit (pass/credit-waits.mjs): each one `decided`
    // has a row after those.
    write(state, { at, repo, batch, eligible, waiting = [], heldBack, spawnable, loopStop = null, outside = null, held = null, full = false, tickets, usageHold = null, limits = [], slowStart = false, fallback = null, everyMs = null }) {
      const wrote = appendPassDecisions(state, () => {
        const stopped = loopStop ? { reason: loopStop } : null;
        // One the loop never reached is held by what kept it from the loop, or what stopped the loop before it.
        const unreached = (t) => (!spawnable.includes(t) ? (outside ? { reason: outside } : passWide() ?? { reason: 'unknown', hold: held ?? 'not a spawn candidate this pass' })
          : stopped ?? passWide() ?? { reason: 'unknown', hold: 'the spawn loop did not reach it' });
        // A resume stays on its session's subscription; any other start is a fresh session on the repo's, or
        // on the one the ticket started on or moved to (drawsOn).
        const fresh = (t) => { const sub = drawsOn(t) ?? repoSub; return sub && poolOf(sub, repoLogin?.name); };
        const next = (t) => ({ stage: nextStage(t, { resume: !!resume(t) }), pool: resume(t) ? startedOn(t, false, loginName) : fresh(t), stage_wait: stageWait(t) });
        const on = (key, r) => (r.verdict === 'started' ? startedOn(tickets.find((t) => t.key === key), !!r.cloud, loginName) : {});
        const slow = (c) => (slowStart && c.verdict === 'held' && ['usage', 'no-login'].includes(c.reason) && c.pool?.vendor === 'codex' ? { ...c, reason: 'login-hold' } : c);
        const candidates = [
          ...[...eligible, ...waiting.filter((t) => rows.has(t.key))].map((t) => { const r = rows.get(t.key) ?? { kind: kindOf(t), verdict: 'held', ...unreached(t) }; return slow({ key: t.key, ...next(t), ...r, ...on(t.key, r) }); }),
          ...heldBack.filter((r) => !rows.has(r.key) && !eligible.includes(r)).map((r) => ({ key: r.key, ...next(r), kind: kindOf(r), verdict: 'held', reason: 'collision' })),
        ];
        const r = rooms();
        // Whichever limit bound a pass with candidates and no start: a hold on every spawn, what stopped the
        // loop, the load limit's room, the machine's worker room, the repo's or memory's room, the batch's
        // own slots, else the first candidate's reason.
        const binding = passWide() ?? stopped ?? (r.load <= 0 ? 'load' : r.machine <= 0 ? 'machine-cap' : r.repo <= 0 ? 'repo-cap' : r.memory <= 0 ? 'memory' : full ? 'slots' : candidates[0] ?? null);
        return passRecord({ at, repo, batch, candidates, rooms: r, binding, tickets, usageHold, limits, kept: readCheck(state), fallback, everyMs });
      });
      return wrote.ok ? [] : [`pass decisions: this pass's record was not written to ${decisionsPath(state)} (${wrote.why})`];
    },
  };
}
