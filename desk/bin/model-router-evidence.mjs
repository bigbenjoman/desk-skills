// The model router's launch evidence: one versioned line per start attempt pass.mjs makes in its spawn
// loop, appended to <state>/workers/<KEY>.launch.jsonl and never rewritten, and the reader that pairs each
// line with the worker's own init record.
//
// A line holds the attempt's id, its ticket and session, the triage record's revision (`inputs_hash`),
// what kind of start it was, the configured, drawn and preflight-selected models, the outcome, the time
// from the attempt's start to its outcome, a fallback reason code, and, with a known revision, the
// pilot's bounded projection (model-router-classify.mjs project) and its version. Nothing else: no ticket
// text, no path, no reason in words.
//
// Recording is one stat and one append, best effort: a sink it cannot write, a file past MAX_FILE_BYTES or
// DESK_LAUNCH_EVIDENCE=off records nothing and changes nothing about the start.
//
// The effective model is only ever the one a worker log's init event names for the attempt's session; a
// session with no such event has an unknown effective model, whatever was attempted. A start recorded
// before this evidence existed (a runs.jsonl line with no launch line) is not read as a fresh local
// build, and its routes stay unknown.
// Run by hand, `node model-router-evidence.mjs <TICKET>` prints that ticket's launch evidence as read.
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTriage } from './batch-state.mjs';
import { SAFE_ID, stateDir } from './desk-env.mjs';
import { PROJECTION_VERSION, project, validProjection } from './model-router-classify.mjs';
import { spawnRecords } from './phase0-report.mjs';
import { readLogFile } from './harvest.mjs';
import { workerLogs } from './worker-cost.mjs';

export const EVIDENCE_VERSION = 1;
export const MAX_LINE_BYTES = 2048;
export const MAX_FILE_BYTES = 1 << 20;
export const UNKNOWN = 'unknown';
// `fresh` only for pass.mjs's startsFresh; `restarted` is Stage 0 with a PR, session or login move behind it.
export const KINDS = Object.freeze(['fresh', 'fix', 'resumed', 'restarted']);
export const OUTCOMES = Object.freeze(['spawned', 'no_login', 'usage_limit', 'preflight_failed', 'memory_held', 'not_recorded', 'spawn_refused']);
const FALLBACKS = Object.freeze({ model: 'model_rejected', endpoint: 'endpoint_refused' });

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:[\]/-]{0,79}$/;
const REVISION = /^[0-9a-f]{8,64}$/;
const model = (m) => (m === '' || m == null ? 'default' : MODEL.test(m) && !m.includes('..') ? m : UNKNOWN);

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

// The fallback a preflight made, as a code.  -> null | one of FALLBACKS
export const fallbackOf = (pre) => (!pre?.fellBack ? null : pre.fellBackWhy ? FALLBACKS.endpoint : FALLBACKS.model);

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

// An attempt begun now, for ticket `t`: `end(outcome, { preflight, pre, session })` records it once.
//   opts: kind (KINDS), configured (the row's model), drawn (the model the start was set to try), on
//   (false records nothing), now (the clock)
export function launchAttempt(state, t, { kind, configured, drawn, on = true, now = Date.now }) {
  const started = now();
  const attempt = randomUUID();
  let done = false;
  return {
    attempt,
    end(outcome, { preflight = undefined, pre = null, session = null } = {}) {
      if (done || !on || !captureOn()) return false;
      done = true;
      try {
        const c = caseOf(state, t);
        return append(state, t.key, {
          type: 'launch', v: EVIDENCE_VERSION, attempt, at: new Date(started).toISOString(), ticket: t.key,
          session: typeof session === 'string' && session ? session : null,
          case_revision: c.revision, kind: KINDS.includes(kind) ? kind : UNKNOWN,
          routes: { configured: model(configured), drawn: model(drawn), preflight: preflight === undefined ? null : model(preflight) },
          outcome: OUTCOMES.includes(outcome) ? outcome : UNKNOWN,
          elapsed_ms: Math.max(0, Math.round(now() - started)),
          fallback: fallbackOf(pre),
          pilot: c.pilot,
        });
      } catch { return false; }
    },
  };
}

// ---- reading ------------------------------------------------------------------------------------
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
      const m = typeof d.model === 'string' && MODEL.test(d.model) ? d.model : UNKNOWN;
      if (!out.has(d.session_id) || out.get(d.session_id) === UNKNOWN) out.set(d.session_id, m);
    }
  }
  return out;
}

// One launch line read: the routes as recorded, and the effective model from its session's init or unknown.
export function classify(line, inits) {
  const init = line.session ? inits.get(line.session) : undefined;
  return {
    attempt: line.attempt, session: line.session ?? null, at: line.at, kind: line.kind,
    fresh_local: line.kind === 'fresh',
    case_revision: line.case_revision ?? null,
    configured: line.routes?.configured ?? UNKNOWN, drawn: line.routes?.drawn ?? UNKNOWN, preflight: line.routes?.preflight ?? UNKNOWN,
    effective: init ?? UNKNOWN, init: init === undefined ? UNKNOWN : 'confirmed',
    outcome: line.outcome, elapsed_ms: line.elapsed_ms ?? null, fallback: line.fallback ?? null, pilot: line.pilot ?? null,
  };
}

// `key`'s launch evidence: each recorded attempt classified, and each start runs.jsonl holds that no
// attempt names, with only what its init confirms.
export function launchEvidence(state, key) {
  const inits = initModels(state, key);
  const launches = launchLines(state, key).map((l) => classify(l, inits));
  const seen = new Set(launches.map((l) => l.session).filter(Boolean));
  const historical = spawnRecords(state).filter((r) => r.ticket === key && !seen.has(r.session)).map((r) => {
    const init = inits.get(r.session);
    return { session: r.session, at: r.at ?? null, fresh_local: UNKNOWN, configured: UNKNOWN, drawn: UNKNOWN, preflight: UNKNOWN,
      effective: init ?? UNKNOWN, init: init === undefined ? UNKNOWN : 'confirmed' };
  });
  return { launches, historical };
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  const key = process.argv[2];
  if (!key || !SAFE_ID.test(key) || process.argv.length > 3) { console.error('usage: model-router-evidence.mjs <TICKET>'); process.exit(2); }
  console.log(JSON.stringify(launchEvidence(stateDir(), key), null, 2));
}
