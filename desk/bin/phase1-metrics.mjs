// The Phase 1 exit metrics (the gate row whose `metrics` is "phase1-exit"), for one repo, from records
// desk already keeps. Read-only; phase-gate.mjs reads them once the gate's window has elapsed.
//
//   code settles      the reconcile step's settles (decisions.jsonl, source reconcile) as a share of
//                     every settled wait: those plus the tickets decider sessions settled with a state
//                     change (decider.mjs settleCounts). Pass at CODE_SHARE or more.
//   decider sessions  sessions per day, one per <state>/decider/<id>.json run record, against the
//                     baseline's. Pass when down DECIDER_CUT or more.
//   repeat parks      decider.jsonl repeat rows, per REPEAT_DAYS. Pass at REPEAT_MAX or fewer.
//   put-offs unshown  not-now put-offs whose deadline passed more than one pass cycle before the window
//                     ended and that no pass had said so of (resurfaced_at) by then, the register read
//                     as it stood at the window's end (not-now.mjs entriesAsOf). Pass at none.
//   wrong restarts    stall-restart.jsonl would-restarts (the shadow) whose worker went on to finish the
//                     stage it was flagged at before any restart, park or failure, judged as a NOT
//                     PROGRESSING flag is (gate-report.mjs flagVerdict). Pass at none, with none open.
//   calls per admit   model calls per ticket admitted (ticket ledger admitted events), each ticket's
//                     triage count: its record's model_calls, a rules record's, or the calls file. A
//                     record from before calls were counted (DS-1136) is PRE_COUNT_CALLS, the one model
//                     triage every triage then made, so a baseline is never higher than it was. An admit
//                     with no record is left out, not counted as none. Pass when down CALLS_CUT or more.
//
// The ratio metrics judge only on MIN_WAITS or more of what they divide by (settled waits, baseline
// sessions, admits with a count in each window); a repo with no Phase 1 records in the window at all is
// too few to judge on every metric, never a pass.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as E from './desk-env.mjs';
import { callsLeft, rulesPath, statePath } from './batch-state.mjs';
import { readDeciderLog, settleCounts } from './decider.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { readDecisions } from './decisions.mjs';
import { flagVerdict, MIN_WAITS, repoRecordsOf, stopRows } from './gate-report.mjs';
import { entriesAsOf, registerLines } from './not-now.mjs';
import { read as readLedger } from './ticket-ledger.mjs';

export const CODE_SHARE = 0.5;
export const DECIDER_CUT = 0.7;
export const REPEAT_MAX = 10;
export const REPEAT_DAYS = 14;
export const CALLS_CUT = 0.5;
export const PRE_COUNT_CALLS = 1;
const DAY_MS = 86_400_000;

// ---- reading -----------------------------------------------------------------------------------------
const RUN_FILE = /^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z\.json$/;
// The decider sessions started under state folder `state`, in ms: its run records are named for the time.
export function sessionTimes(state) {
  let names = [];
  try { names = readdirSync(join(state, 'decider')); } catch { return []; }
  return names.flatMap((n) => { const m = RUN_FILE.exec(n); const ms = m ? Date.parse(`${m[1]}:${m[2]}:${m[3]}.${m[4]}Z`) : NaN; return Number.isFinite(ms) ? [ms] : []; });
}

const readJson = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const intOf = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

// The model calls ticket `key`'s triage made, from the first of `states` holding a count; else
// PRE_COUNT_CALLS where one holds a record written before calls were counted, else null.
export function triageCalls(states, key) {
  for (const s of states) {
    const n = intOf(readJson(statePath(s, 'triage', key))?.model_calls) ?? intOf(readJson(rulesPath(s, key))?.model_calls) ?? callsLeft(s, key);
    if (n != null) return n;
  }
  return states.some((s) => readJson(statePath(s, 'triage', key))) ? PRE_COUNT_CALLS : null;
}

// Repo `repo`'s records ({ slug, ledger, states }, gate-report.mjs configuredRepoRecords' shape):
// { sessions, log, decisions, putOffs, restarts, admits, ledgerFrom }, times in ms.
export function gather(repo) {
  const states = [...new Set(repo.states)];
  let events = [];
  try { events = existsSync(join(repo.ledger, 'ledger')) ? readLedger(repo.ledger).events : []; } catch { /* unread: none */ }
  const stops = stopRows(states);
  const restarts = states.flatMap((s) => jsonlRows(join(s, 'stall-restart.jsonl'))).filter((e) => e.kind === 'would-restart' && Number.isFinite(Date.parse(e.at)))
    .map((e) => { const flag = { key: e.key, stage: e.stage, at: Date.parse(e.at) }; return { ...flag, verdict: flagVerdict(events, stops, flag) }; });
  const admits = events.filter((ev) => ev.type === 'admitted').map((ev) => ({ key: ev.key, at: Date.parse(ev.at), calls: triageCalls(states, ev.key) }));
  // Each state folder's register as its lines, so a window reads it as it stood at its end.
  const putOffs = states.flatMap((s) => { const r = registerLines(s); return r.ok ? [r.lines] : []; });
  return {
    slug: repo.slug,
    sessions: states.flatMap(sessionTimes),
    log: states.flatMap(readDeciderLog),
    decisions: states.flatMap((s) => readDecisions(s).taken),
    putOffs, restarts, admits,
    ledgerFrom: Date.parse(events[0]?.at ?? '') || null,
  };
}

// The repo the current directory is in, as gather reads it.
export function repoRecords(slug = E.repoSlug()) {
  const r = repoRecordsOf(slug);
  return { ...r, states: [E.batchPaths(slug).state, ...r.states] };
}

// ---- figures -----------------------------------------------------------------------------------------
const inside = (ms, { from, to }) => ms >= from && ms < to;

// One window's figures ({ from, to } in ms, `to` exclusive); `graceMs` is how long a passed deadline may
// go unshown before it counts.
export function figuresOf(r, w, graceMs = 0) {
  const days = (w.to - w.from) / DAY_MS;
  const s = settleCounts(r.log, r.decisions, w.from, w.to);
  const sessions = r.sessions.filter((ms) => inside(ms, w)).length;
  const admits = r.admits.filter((a) => inside(a.at, w));
  const counted = admits.filter((a) => a.calls != null);
  const restarts = r.restarts.filter((f) => inside(f.at, w));
  const held = r.putOffs.flatMap((lines) => [...entriesAsOf(lines, w.to - 1).values()]);
  const unshown = held.filter((e) => !e.claim && !e.dismissed && Date.parse(e.deadline ?? '') <= w.to - graceMs && !e.resurfaced_at);
  const records = sessions + s.code + r.log.filter((x) => inside(Date.parse(x.at), w)).length + restarts.length + admits.length
    + r.putOffs.flat().filter((e) => e.deadline && inside(Date.parse(e.at ?? ''), w)).length;
  return {
    days, records,
    settles: { code: s.code, decider: s.deciderChanged },
    sessions: { n: sessions, perDay: days > 0 ? sessions / days : null },
    repeats: { n: s.repeats, perPeriod: days > 0 ? (s.repeats / days) * REPEAT_DAYS : null },
    putOffs: { unshown: unshown.length, keys: unshown.map((e) => e.ticket || e.key) },
    restarts: { n: restarts.length, wrong: restarts.filter((f) => f.verdict === 'false').length, open: restarts.filter((f) => f.verdict === 'open').length },
    admits: { n: admits.length, counted: counted.length, perAdmit: counted.length ? counted.reduce((n, a) => n + a.calls, 0) / counted.length : null,
      late: r.ledgerFrom != null && r.ledgerFrom > w.from },
  };
}

// ---- the gate ----------------------------------------------------------------------------------------
const pct = (x) => `${Math.floor(x * 100)}%`;
const fixed = (x) => (x == null ? '-' : Number(x).toFixed(2));
const downText = (cut) => (cut >= 0 ? `down ${pct(cut)}` : `up ${pct(-cut)}`);
const tooFew = (name, text) => ({ name, verdict: 'too few', text: `${text}, too few to judge` });

// The checks for `slug` from the baseline's and the current window's figures: { verdict, checks, metrics }.
export function judge({ slug, baseline, current }) {
  const c = current, b = baseline;
  if (!c.records) {
    const checks = ['code settles', 'decider sessions', 'repeat parks', 'put-offs', 'wrong restarts', 'calls per admit']
      .map((name) => tooFew(name, `${name}: ${slug} has no Phase 1 records in the window`));
    return { verdict: 'too few to judge', checks, metrics: { [slug]: { records: 0 } } };
  }
  const settled = c.settles.code + c.settles.decider;
  const share = settled ? c.settles.code / settled : null;
  const sessionCut = b.sessions.perDay ? 1 - c.sessions.perDay / b.sessions.perDay : null;
  const callsCut = b.admits.perAdmit ? 1 - c.admits.perAdmit / b.admits.perAdmit : null;
  const checks = [
    settled < MIN_WAITS ? tooFew('code settles', `code settles: ${settled} settled waits`)
      : { name: 'code settles', verdict: share >= CODE_SHARE ? 'pass' : 'fail', text: `code settled ${c.settles.code} of ${settled} waits (${pct(share)}; pass at ${pct(CODE_SHARE)})` },
    b.sessions.n < MIN_WAITS ? tooFew('decider sessions', `decider sessions: ${b.sessions.n} in the baseline`)
      : { name: 'decider sessions', verdict: sessionCut >= DECIDER_CUT ? 'pass' : 'fail',
        text: `decider sessions ${fixed(c.sessions.perDay)}/day against ${fixed(b.sessions.perDay)}/day in the baseline, ${downText(sessionCut)} (pass at ${pct(DECIDER_CUT)})` },
    { name: 'repeat parks', verdict: c.repeats.perPeriod <= REPEAT_MAX ? 'pass' : 'fail', text: `repeat parks ${fixed(c.repeats.perPeriod)} per ${REPEAT_DAYS} days (${c.repeats.n}; pass at ${REPEAT_MAX} or fewer)` },
    { name: 'put-offs', verdict: c.putOffs.unshown ? 'fail' : 'pass', text: `put-offs past their deadline and unshown: ${c.putOffs.unshown}${c.putOffs.unshown ? ` (${c.putOffs.keys.join(', ')})` : ''}` },
    c.restarts.wrong ? { name: 'wrong restarts', verdict: 'fail', text: `wrong would-restarts in shadow: ${c.restarts.wrong} of ${c.restarts.n}` }
      : c.restarts.open ? tooFew('wrong restarts', `wrong would-restarts in shadow: none yet, but ${c.restarts.open} of ${c.restarts.n} not yet decided`)
        : { name: 'wrong restarts', verdict: 'pass', text: `wrong would-restarts in shadow: none of ${c.restarts.n}` },
    c.admits.late || b.admits.late ? tooFew('calls per admit', 'model calls per admit: the ticket ledger starts after a window does')
      : c.admits.counted < MIN_WAITS || b.admits.counted < MIN_WAITS || !b.admits.perAdmit
        ? tooFew('calls per admit', `model calls per admit: ${c.admits.counted} admits with a count now, ${b.admits.counted} in the baseline${b.admits.counted && !b.admits.perAdmit ? ', none of them made a call to cut' : ''}`)
        : { name: 'calls per admit', verdict: callsCut >= CALLS_CUT ? 'pass' : 'fail',
          text: `model calls per admit ${fixed(c.admits.perAdmit)} against ${fixed(b.admits.perAdmit)} in the baseline, ${downText(callsCut)} (pass at ${pct(CALLS_CUT)})` },
  ];
  const verdict = checks.some((x) => x.verdict === 'fail') ? 'fail' : checks.some((x) => x.verdict === 'too few') ? 'too few to judge' : 'pass';
  const metrics = { [slug]: {
    code_settle_share: { value: share, settled, threshold: CODE_SHARE, rule: `at least ${pct(CODE_SHARE)} of settled waits` },
    decider_sessions_per_day: { value: c.sessions.perDay, sessions: c.sessions.n, baseline: b.sessions.perDay, baseline_sessions: b.sessions.n,
      threshold: b.sessions.perDay == null ? null : b.sessions.perDay * (1 - DECIDER_CUT), rule: `down at least ${pct(DECIDER_CUT)} on the baseline` },
    repeat_parks_per_14_days: { value: c.repeats.perPeriod, repeats: c.repeats.n, threshold: REPEAT_MAX, rule: `at most ${REPEAT_MAX} per ${REPEAT_DAYS} days` },
    put_offs_unshown: { value: c.putOffs.unshown, threshold: 0, rule: 'none past its deadline and unshown' },
    wrong_would_restarts: { value: c.restarts.wrong, would_restarts: c.restarts.n, open: c.restarts.open, threshold: 0, rule: 'none in shadow' },
    model_calls_per_admit: { value: c.admits.perAdmit, admits: c.admits.n, counted: c.admits.counted, baseline: b.admits.perAdmit, baseline_counted: b.admits.counted,
      threshold: b.admits.perAdmit == null ? null : b.admits.perAdmit * (1 - CALLS_CUT), rule: `down at least ${pct(CALLS_CUT)} on the baseline` },
  } };
  return { verdict, checks, metrics };
}
