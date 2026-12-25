// The model router's launch evidence: one versioned line per start attempt the pass makes, from whichever
// start path made it (PATHS), appended to <state>/workers/<KEY>.launch.jsonl and never rewritten, and the
// reader that pairs each line with the worker's own init record.
//
// A line holds the attempt's id, its ticket and session, the triage record's revision (`inputs_hash`),
// what kind of start it was and the path that made it, the configured, drawn and preflight-selected
// models, the outcome, the time from the attempt's start to its outcome, the fallback (`none`, or what it
// fell back from and why, as codes), the id of the memory lease it reserved (mem-lease.mjs) where it has
// one, and, with a known revision, the pilot's bounded projection (model-router-classify.mjs project) and
// its version. Nothing else: no ticket text, no path, no reason in words.
//
// Recording is one stat and one append, best effort: a sink it cannot write, a file past MAX_FILE_BYTES or
// DESK_LAUNCH_EVIDENCE=off records nothing and changes nothing about the start.
//
// The effective model is only ever the one a worker log's init event names for the attempt's session; a
// session with no such event has an unknown effective model, whatever was attempted, and a cloud start's,
// whose session log never reaches this computer, is `unobserved`. A line written before every start named
// its fallback has a null one, read as unknown. A start recorded
// before this evidence existed (a runs.jsonl line with no launch line) is not read as a fresh local
// build, and its routes stay unknown.
// Run by hand, `node model-router-evidence.mjs <TICKET>` prints that ticket's launch evidence as read.
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTriage } from './batch-state.mjs';
import { SAFE_ID, stateDir } from './desk-env.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { PROJECTION_VERSION, project, validProjection } from './model-router-classify.mjs';
import { MODEL_ID, initModel } from './launched-model.mjs';
import { makerOf } from './models-common.mjs';
import { spawnRecords } from './phase0-report.mjs';
import { everyTicket, isArchived, owesReopen, prClosed } from './queue-store.mjs';
import { readLogFile } from './harvest.mjs';
import { workerLogs } from './worker-cost.mjs';
import { stopsFile } from './worker-stop.mjs';

export const EVIDENCE_VERSION = 1;
export const MAX_LINE_BYTES = 2048;
export const MAX_FILE_BYTES = 1 << 20;
export const UNKNOWN = 'unknown';
// `fresh` only for pass.mjs's startsFresh; `restarted` is Stage 0 with a PR, session or login move behind it.
// `no_code` is a fix try told to change no code (CODELESS), whatever its start path calls it.
export const NO_CODE = 'no_code';
export const KINDS = Object.freeze(['fresh', 'fix', NO_CODE, 'resumed', 'restarted']);
// The fix-tries.mjs kinds whose brief says to change no code: a review of a head, and missing screenshots.
const CODELESS = Object.freeze(['rereview', 'capture']);
// `main` is pass.mjs's spawn loop; the rest are pass/start-local.mjs spawnHandoff and startFromCheckpoint,
// pass/holds-run.mjs spawnAudit, pass/start-basefix.mjs spawnBaseFix and pass/start-cloud.mjs spawnCloud
// and sendCloudFix.
export const PATHS = Object.freeze(['main', 'handoff', 'checkpoint', 'hold_release', 'base_fix', 'cloud']);
export const UNOBSERVED = 'unobserved';
export const NO_FALLBACK = 'none';
// Whether a read fallback is one: `{ from, reason }`, or an older line's bare reason code; never `none` or `unknown`.
export const fellBack = (f) => f != null && f !== NO_FALLBACK && f !== UNKNOWN;
export const OUTCOMES = Object.freeze(['spawned', 'no_login', 'usage_limit', 'preflight_failed', 'memory_held', 'not_recorded', 'spawn_refused']);
const FALLBACKS = Object.freeze({ model: 'model_rejected', endpoint: 'endpoint_refused', limit: 'usage_limit' });

const REVISION = /^[0-9a-f]{8,64}$/;
const LEASE_ID = /^[\w:.-]{1,80}$/;
const model = (m) => (m === '' || m == null ? 'default' : MODEL_ID.test(m) && !m.includes('..') ? m : UNKNOWN);

export const evidencePath = (state, key) => join(state, 'workers', `${key}.launch.jsonl`);
const captureOn = () => process.env.DESK_LAUNCH_EVIDENCE !== 'off';

// The triage record's revision and, with one, the pilot's projection of it.  -> { revision, pilot }
export function caseOf(state, t) {
  let rec;
  try { rec = readTriage(state, t.key); } catch { return { revision: null, pilot: null }; }
  const revision = typeof rec?.inputs_hash === 'string' && REVISION.test(rec.inputs_hash) ? rec.inputs_hash : null;
  if (!revision) return { revision: null, pilot: null };
  const projection = project(rec, t);
  return { revision, pilot: validProjection(projection) ? { projection_version: PROJECTION_VERSION, projection } : null };
}

// The fallback a preflight made: the drawn model it fell back from, and why as a code.  -> null | { from, reason }
export const fallbackOf = (pre) => (!pre?.fellBack ? null : { from: model(pre.fellBack), reason: pre.fellBackWhy ? FALLBACKS.endpoint : FALLBACKS.model });
// A start the usage-limit fallback order (pass/limit-chain.mjs) gave to another vendor, Claude being at its limit.
export const chainFallback = (pick) => (pick?.chain ? { from: 'claude', reason: FALLBACKS.limit } : null);

// One line appended, or false where it was not.
export function append(state, key, line) {
  if (!captureOn()) return false;
  const text = `${JSON.stringify(line)}\n`;
  if (Buffer.byteLength(text) > MAX_LINE_BYTES) return false;
  const path = evidencePath(state, key);
  try {
    let size = 0;
    try { size = statSync(path).size; } catch { mkdirSync(join(state, 'workers'), { recursive: true }); }
    if (size + Buffer.byteLength(text) > MAX_FILE_BYTES) return false;
    appendFileSync(path, text);
    return true;
  } catch { return false; }
}

// An attempt begun now, for ticket `t`: `end(outcome, { preflight, pre, pick, session, reservation })`
// records it once, `reservation` the id of the memory lease taken for it. Its fallback is the fallback
// order's where `pick` came from it, else the preflight's, else `none`.
//   opts: kind (KINDS), path (PATHS), configured (the row's model), drawn (the model the start was set to
//   try), effective (UNOBSERVED where no init event can name it), on (false records nothing), now (the clock)
export function launchAttempt(state, t, { kind, path = 'main', configured, drawn, effective = null, on = true, now = Date.now }) {
  const started = now();
  const attempt = randomUUID();
  const kindOf = kind === 'fix' && CODELESS.includes(t.fix?.kind) ? NO_CODE : KINDS.includes(kind) ? kind : UNKNOWN;
  let done = false;
  return {
    attempt,
    end(outcome, { preflight = undefined, pre = null, pick = null, session = null, reservation = null } = {}) {
      if (done || !on || !captureOn()) return false;
      done = true;
      try {
        const c = caseOf(state, t);
        return append(state, t.key, {
          type: 'launch', v: EVIDENCE_VERSION, attempt, at: new Date(started).toISOString(), ticket: t.key,
          session: typeof session === 'string' && session ? session : null,
          case_revision: c.revision, kind: kindOf, path: PATHS.includes(path) ? path : UNKNOWN,
          routes: { configured: model(configured), drawn: model(drawn), preflight: preflight === undefined ? null : model(preflight) },
          outcome: OUTCOMES.includes(outcome) ? outcome : UNKNOWN,
          elapsed_ms: Math.max(0, Math.round(now() - started)),
          fallback: chainFallback(pick) ?? fallbackOf(pre) ?? NO_FALLBACK,
          ...(effective === UNOBSERVED ? { effective_model: UNOBSERVED } : {}),
          ...(LEASE_ID.test(reservation ?? '') ? { reservation } : {}),
          pilot: c.pilot,
        });
      } catch { return false; }
    },
  };
}

// ---- reading ------------------------------------------------------------------------------------
// Each ticket's historical outcome from the queue: `merged` once it records a merge, `not_merged` once
// it is archived without one or its PR was closed unmerged. A ticket still in flight has none yet, and
// is left out, so it reads as unknown; so is a PR the pass closed only to restart its CI and owes a
// reopen.  -> Map(key -> outcome)
export function ticketOutcomes(q) {
  const out = new Map();
  for (const [key, t] of Object.entries(everyTicket(q))) {
    if (t?.merged_at) out.set(key, 'merged');
    else if (isArchived(q, key) || (prClosed(t) && !owesReopen(t))) out.set(key, 'not_merged');
  }
  return out;
}

const SUFFIX = basename(evidencePath('', ''));
// Every ticket with launch evidence in `state`, or none where it has no workers folder.
export function launchKeys(state) {
  let names = [];
  try { names = readdirSync(join(state, 'workers')); } catch { return []; }
  return names.filter((f) => f.endsWith(SUFFIX)).map((f) => f.slice(0, -SUFFIX.length)).filter((k) => SAFE_ID.test(k));
}

const lines = (text) => text.split('\n').flatMap((l) => { try { const d = l ? JSON.parse(l) : null; return d ? [d] : []; } catch { return []; } });

// Every launch line recorded for `key`, oldest first; a line of another version or shape is left out.
export function launchLines(state, key) {
  let text = '';
  try { text = readFileSync(evidencePath(state, key), 'utf8'); } catch { return []; }
  return lines(text).filter((d) => d?.type === 'launch' && d.v === EVIDENCE_VERSION && typeof d.attempt === 'string');
}

// The model each session's init event names, from every log of `key`'s rounds.  -> Map session -> model
export function initModels(state, key) {
  const out = new Map();
  for (const f of workerLogs(state, key)) {
    let text = '';
    try { text = readLogFile(f); } catch { continue; }
    for (const d of lines(text)) {
      if (d?.type !== 'system' || d.subtype !== 'init' || typeof d.session_id !== 'string' || !d.session_id) continue;
      const m = initModel(d) ?? UNKNOWN;
      if (!out.has(d.session_id) || out.get(d.session_id) === UNKNOWN) out.set(d.session_id, m);
    }
  }
  return out;
}

// One launch line read: the routes as recorded, and the effective model from its session's init, else
// unobserved where the line says no init can name it, else unknown. A line with no path is the spawn loop's.
export function classify(line, inits) {
  const init = line.session ? inits.get(line.session) : undefined;
  const path = line.path ?? 'main';
  return {
    attempt: line.attempt, session: line.session ?? null, at: line.at, kind: line.kind, path,
    fresh_local: line.kind === 'fresh' && path === 'main',
    case_revision: line.case_revision ?? null,
    configured: line.routes?.configured ?? UNKNOWN, drawn: line.routes?.drawn ?? UNKNOWN, preflight: line.routes?.preflight ?? UNKNOWN,
    effective: init ?? (line.effective_model === UNOBSERVED ? UNOBSERVED : UNKNOWN), init: init === undefined ? UNKNOWN : 'confirmed',
    outcome: line.outcome, elapsed_ms: line.elapsed_ms ?? null, fallback: line.fallback ?? UNKNOWN, reservation: line.reservation ?? null, pilot: line.pilot ?? null,
  };
}

// `key`'s launch evidence: each recorded attempt classified, and each start runs.jsonl holds that no
// attempt names, with only what its init confirms. `records` is spawnRecords(state), for a caller that
// reads many tickets to read once, and `inits` initModels' answer where the caller has it without reading
// every log (the usage ledger's `actual_model`).
export function launchEvidence(state, key, records = spawnRecords(state), inits = initModels(state, key)) {
  const launches = launchLines(state, key).map((l) => classify(l, inits));
  const seen = new Set(launches.map((l) => l.session).filter(Boolean));
  const historical = records.filter((r) => r.ticket === key && !seen.has(r.session)).map((r) => {
    const init = inits.get(r.session);
    return { session: r.session, at: r.at ?? null, fresh_local: UNKNOWN, configured: UNKNOWN, drawn: UNKNOWN, preflight: UNKNOWN,
      effective: init ?? UNKNOWN, init: init === undefined ? UNKNOWN : 'confirmed' };
  });
  return { launches, historical };
}

// Who wrote the work of a start that could change code: by the model its init event proved, else Codex
// where its record says Codex ran it (which logs no init event), else null. An endpoint's init may name its
// model with no provider, which the start's route has.
function authorOf(l, records) {
  if (l.init !== 'confirmed') return records.some((r) => r.runner === 'codex' && r.session === l.session) ? 'codex' : null;
  const route = String(l.preflight ?? '');
  return makerOf(route.endsWith(`/${l.effective}`) ? route : l.effective);
}
// Every author of one ticket's work, each once, from its launch evidence (launchEvidence's) and the start
// `records` it was read with: the starts before `before`, a time in ms, or all of them.
//   -> [a models-common.mjs maker, or null for a start whose model was not confirmed]
export function authorsOf({ launches, historical }, records, before = Infinity) {
  const wrote = [...launches.filter((l) => l.outcome === 'spawned' && l.kind !== NO_CODE), ...historical].filter((l) => !(Date.parse(l.at) >= before));
  return [...new Set(wrote.map((l) => authorOf(l, records)))];
}

// What cut a session short that was not its own work, from its stop row (stop-row.mjs stopRowOf), or null:
//   usage_limit  it exited at a usage limit, or was moved off its login at one
//   machine      stopped for a maintenance window or a planned reboot, or the computer could not run commands
//   outage       its start was refused or never came up after it was recorded running, so it went back to wait
//   died         its process ended with no marker and nothing of desk's ended it
// An outage is only ever the row's named `cause`: a session that stopped short of its PR stage is sent back
// with the same class and action. Any other session desk ended itself (`reaped`: hung, or stopped by a
// person) has none.
export function stopCause(row) {
  const act = row?.host_action;
  if (act === 'resume-usage') return 'usage_limit';
  if (act === 'resume-maintenance' || act === 'resume-reboot') return 'machine';
  return row?.cause ?? (row?.class === 'killed' && !row.reaped ? 'died' : null);
}

// How each session of `key` ended, from its stop rows (worker-stop.mjs writeStopRow): the last row a
// session left, however many it did.
//   -> Map session -> { end: { class, inferred (it printed no end marker), at, cut (stopCause) }, observed: the model
//      a Codex session's own log named (codex-worker.mjs), or null }
function stopResults(state, key) {
  return new Map(jsonlRows(stopsFile(join(state, 'workers', `${key}.exit.json`))).filter((d) => typeof d.session === 'string' && d.session)
    .map((d) => [d.session, { end: { class: d.class ?? null, inferred: d.end_marker_inferred === true, at: d.at ?? null, cut: stopCause(d) }, observed: initModel(d.observed) }]));
}

// `key`'s attempts, oldest first, each once: its launch evidence, the model its init event proved (null
// where none did), and its result, unless a later start fences it. A session has the ticket only until the
// next one starts, so a result with no time, or one later than that start, is not taken:
//   fence   null, `superseded` where a later start came and it left no result, or `stale_result` where
//           its result came after that start
// `started` is whether a session was started for it, and `starts` when each start of that session was
// recorded, resumes included: one started again since it last stopped has no result yet. A start with no
// launch line has a null attempt and `decision` false. `observed_model` is a Codex session's, which has no init
// event (stopResults), and null for any other. `spawns` and `inits` are as for launchEvidence.
export function attemptEvidence(state, key, spawns = spawnRecords(state), inits = undefined) {
  const { launches, historical } = launchEvidence(state, key, spawns, inits);
  const results = stopResults(state, key);
  const records = Map.groupBy(spawns.filter((r) => r.ticket === key), (r) => r.session);
  const once = (rows, id) => [...new Map(rows.map((r) => [r[id], r]).reverse()).values()];
  const all = [
    ...once(launches, 'attempt').map((l) => ({ ...l, decision: true, started: l.outcome === 'spawned' })),
    ...once(historical, 'session').map((h) => ({ ...h, attempt: null, kind: UNKNOWN, decision: false, started: true })),
  ].sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
  return all.map((a, i) => {
    const starts = (records.get(a.session) ?? []).map((r) => r.at ?? null);
    const next = a.started ? all.slice(i + 1).find((x) => x.started) : null;
    const { end: last = null, observed: observed_model = null } = results.get(a.session) ?? {};
    const result = last && [a.at, ...starts].some((at) => Date.parse(at) > Date.parse(last.at)) ? null : last;
    // A result after a fix sent to the same session (pass/start-cloud.mjs sendCloudFix) is that fix's.
    const fence = !next || Date.parse(result?.at) <= Date.parse(next.at) ? null : result && next.session !== a.session ? 'stale_result' : 'superseded';
    return { ...a, starts, actual_model: a.init === 'confirmed' && a.effective !== UNKNOWN ? a.effective : null, observed_model, result: fence ? null : result, fence };
  });
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  const key = process.argv[2];
  if (!key || !SAFE_ID.test(key) || process.argv.length > 3) { console.error('usage: model-router-evidence.mjs <TICKET>'); process.exit(2); }
  console.log(JSON.stringify(launchEvidence(stateDir(), key), null, 2));
}
