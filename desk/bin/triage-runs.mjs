#!/usr/bin/env node
// Every triage run that made a model call, a row each in <state>/triage/runs.jsonl, appended and never
// overwritten: what control-plane-records.mjs counts triage's calls by, as <KEY>.log, which each triage of a
// ticket starts afresh, holds the latest run's alone, and the fingerprint of its inputs control-plane-report.mjs
// counts its repeats by (call-fingerprint.mjs repeatVerdicts). triage.sh appends one as it exits.
//
//   triage-runs.mjs append <state> <TICKET> --started <iso> --calls <n> --log <path> --rc <exit> [--hash <h>] [--out <record>]
//
// A row: { at, ticket, calls, sessions, fingerprint, fingerprint_version, verdict }. `sessions` are the
// sessions the run's log started, `fingerprint` its record's inputs_hash (triage-inputs.mjs), null where the
// ticket could not be read, and `verdict` the lane and triage's own size estimate (`sized`) of the record it finished, null for a run that
// did not finish one.
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendRows } from './session-cost.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { callEvents } from './triage-log.mjs';

// The version of what a row's fingerprint is, recorded with it: two of different versions are never matched.
export const TRIAGE_RUNS_VERSION = 1;

export const runsPath = (state) => join(state, 'triage', 'runs.jsonl');
export const readTriageRuns = (state) => jsonlRows(runsPath(state));

// The sessions a triage log's calls ran in (triage-log.mjs), or a stream-json log's init lines start, in
// order, each once.
export function sessionsIn(text) {
  const ids = new Set(callEvents(text).map((c) => c.session_id).filter(Boolean));
  for (const l of String(text).split('\n')) {
    if (!l.includes('"init"')) continue;
    try { const d = JSON.parse(l); if (d.type === 'system' && d.subtype === 'init' && d.session_id) ids.add(d.session_id); } catch { /* a torn line */ }
  }
  return [...ids];
}

const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };

// One run's row: `log` and `out` are the paths of its stream-json log and its record, `rc` how it exited.
export function runRow({ ticket, started, calls, log, rc, hash = '', out = null }) {
  let verdict = null;
  if (Number(rc) === 0 && out) {
    // `sized` is triage's own estimate (triage.sh); `size` is the tracker's Size (ticket-facts.mjs), an input.
    try { const d = JSON.parse(read(out)); if (d?.lane) verdict = { lane: d.lane, sized: d.sized ?? null }; } catch { /* no record */ }
  }
  return { at: started, ticket, calls: Number(calls) || 0, sessions: sessionsIn(read(log)), fingerprint: hash || null, fingerprint_version: TRIAGE_RUNS_VERSION, verdict };
}

// Every triage run the state folders `states` hold, as call-fingerprint.mjs repeatVerdicts counts them. A
// fingerprint is the ticket's own, so two tickets read alike are never matched.
export const triageCalls = (states) => states.flatMap(readTriageRuns).map((r) => ({
  caller: 'triage', at: Date.parse(r.at), fingerprint: r.fingerprint == null ? null : `${r.ticket} ${r.fingerprint}`, version: r.fingerprint_version ?? null, verdict: r.verdict ?? null,
}));

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
const usage = () => {
  console.error('usage: triage-runs.mjs append <state> <TICKET> --started <iso> --calls <n> --log <path> --rc <exit> [--hash <h>] [--out <record>]');
  process.exit(2);
};
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  append(state, ticket, ...rest) {
    const opt = (name) => { const i = rest.indexOf(name); return i < 0 ? undefined : rest[i + 1]; };
    if (!state || !ticket || !opt('--started') || opt('--calls') == null || !opt('--log')) usage();
    appendRows(runsPath(state), [runRow({ ticket, started: opt('--started'), calls: opt('--calls'), log: opt('--log'), rc: opt('--rc'), hash: opt('--hash'), out: opt('--out') })]);
  },
};
if (isMain) {
  const [verb, ...args] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, verb) ? SUBCOMMANDS[verb] : usage)(...args);
}
