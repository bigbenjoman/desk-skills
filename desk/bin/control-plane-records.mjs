// What each control-plane caller recorded of its own calls, for control-plane-report.mjs to check the
// session transcripts against:
//   decider        <state>/decider/<id>.json (claude's JSON result) and the session rows of decider.jsonl
//   follow-steps   <state>/follow/<KEY>-<ms>.json
//   investigator   <state>/investigators/<issue id>.json, which a later look at the same issue overwrites
//   triage         <state>/triage/<KEY>.log (every pass's stream) and <KEY>.calls (how many it made), which
//                  the ticket's next triage overwrites; counts only
//   usage probe    <usage dir>/probe[.<login>].log, the login's latest probe alone; counts only
// A batch's records move with its state folder when it is archived, and are still found there. No other
// caller records its calls' cost. Nothing here reads a transcript, so the two stay independent.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { callsLeft } from './batch-state.mjs';
import { archivedStates } from './batches.mjs';
import { loginOf } from './claude-logins.mjs';
import { readDeciderLog, runTime } from './decider.mjs';
import { BATCHES_DIR } from './desk-env.mjs';
import { DECIDER_STATE, FOLLOW_STATE } from './prompt-openings.mjs';
import { loginProbeLog } from './usage-probe.mjs';
import { lastResult } from './worker-cost.mjs';

const TRIAGE_WRITES = JSON.parse(readFileSync(new URL('./triage-openings.json', import.meta.url), 'utf8')).writes;

// Each caller's check: whether its records hold dollars, and whether it keeps only the latest record
// per key (a ticket, a login, a Sentry issue).
export const RECORDED = {
  decider: { usd: true, latest: false },
  'follow-steps': { usd: true, latest: false },
  investigator: { usd: true, latest: true },
  triage: { usd: false, latest: true },
  'usage probe': { usd: false, latest: true },
};

export const canon = (p) => { try { return realpathSync(p); } catch { return p; } };
const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
const mtime = (p) => { try { return statSync(p).mtimeMs; } catch { return NaN; } };
const names = (dir) => { try { return readdirSync(dir); } catch { return []; } };

// The text of `prompt` after `phrase`, up to `end`, or null where it has no such phrase.
const after = (prompt, phrase, end) => { const i = prompt.indexOf(phrase); return i < 0 ? null : prompt.slice(i + phrase.length).split(end, 1)[0]; };
// The folders the state folder `state` a session was given is now: itself, and each archive of its batch.
const heldIn = (state) => [state, ...(basename(dirname(state)) === BATCHES_DIR ? archivedStates(dirname(dirname(state)), basename(state)) : [])].filter(existsSync);

// Where a transcript's session was recorded: the folder its caller's records are in, or for a caller that
// keeps one record per key that key (`latest` in readRecords), in each place its state folder now is. Read
// from its prompt (the state folder and ticket each prompt names), its working folder (an investigator's
// `<issue id>.tree`) or its login (`projects`, where its transcript is). -> [path], none where its state
// folder is gone, or null where the session does not say.
export function recordOf({ caller, prompt, cwd, projects }) {
  const under = (state, ...path) => (state ? heldIn(state).map((d) => join(canon(d), ...path)) : null);
  // <state>/<kind>/<name>
  const named = (path) => (path ? under(dirname(dirname(path)), basename(dirname(path)), basename(path)) : null);
  if (caller === 'usage probe') return [canon(projects)];
  if (caller === 'investigator') return cwd.endsWith('.tree') ? named(cwd.replace(/\.tree$/, '')) : null;
  if (caller === 'triage') return named(after(prompt, TRIAGE_WRITES, /(?:\.challenge)?\.json\b/));
  if (caller === 'decider') return under(after(prompt, `${DECIDER_STATE} (`, /[)\n]/), 'decider');
  if (caller === 'follow-steps') return under(after(prompt, FOLLOW_STATE, /[,\n]/), 'follow');
  return null;
}

// What a call's `--output-format json` output says of it: { session, usd }, each null where it left no
// result (it was stopped, or is still running).
function resultIn(text) {
  const d = lastResult(text);
  return { session: d?.session_id ?? null, usd: Number.isFinite(d?.total_cost_usd) ? d.total_cost_usd : null };
}

// The sessions a stream-json log starts, and when it began: its first timestamped line, else when the
// file was written.
function streamIn(path) {
  const text = read(path);
  const ids = new Set();
  for (const l of text.split('\n')) {
    if (!l.includes('"init"')) continue;
    try { const d = JSON.parse(l); if (d.type === 'system' && d.subtype === 'init' && d.session_id) ids.add(d.session_id); } catch { /* a torn line */ }
  }
  const at = Date.parse(/"timestamp":"([^"]+)"/.exec(text)?.[1] ?? '');
  return { ids, at: Number.isFinite(at) ? at : mtime(path) };
}

const followAt = (id) => Number(/-(\d{12,})$/.exec(id)?.[1] ?? NaN);
const DAY_MS = 24 * 60 * 60 * 1000;

// The ids of the calls whose results are still in `<state>/<kind>`, by the time `at` reads from each.
const resultIds = (state, kind, at) => names(join(state, kind)).filter((n) => n.endsWith('.json')).map((n) => basename(n, '.json'))
  .filter((id) => Number.isFinite(at(id)));

// Every decider call `state` recorded: [{ id, at, kept (its result file is there), row (its session row in
// decider.jsonl, or null) }]. A session row stands in for a result file since removed.
function deciderRuns(state) {
  const kept = new Set(resultIds(state, 'decider', runTime));
  const rows = new Map(readDeciderLog(state).filter((r) => r.kind === 'session' && Number.isFinite(runTime(r.id))).map((r) => [r.id, r]));
  return [...new Set([...kept, ...rows.keys()])].map((id) => ({ id, at: runTime(id), kept: kept.has(id), row: rows.get(id) ?? null }));
}

// Every caller's records from `from` (ms) on, across the state folders `states`, and each login's probe
// log for the transcript folders `projects`.
//   -> { <caller>: { calls: [{ session, at, usd }], ids, oldest, latest: Map(key -> { ids, at }) } }
// `calls` is one entry per call recorded, `session` null where the record names none and `usd` null
// where it has no cost, and `ids` the sessions they name. `oldest` is when the caller's earliest record
// still kept was made, in or out of the window, and `latest` each key's one kept record: the session ids
// in it, and when it began or, for one whose output holds no time, was last written.
export function readRecords({ states, projects, usage, from }) {
  const out = Object.fromEntries(Object.keys(RECORDED).map((c) => [c, { calls: [], ids: new Set(), oldest: Infinity, latest: new Map() }]));
  // A session that began just before the window is dated by its transcript, so its record is read too.
  const since = from - DAY_MS;
  const keep = (caller, at, call) => {
    if (!Number.isFinite(at)) return;
    out[caller].oldest = Math.min(out[caller].oldest, at);
    if (at < since) return;
    const c = { at, ...call() };
    out[caller].calls.push(c);
    if (c.session) out[caller].ids.add(c.session);
  };
  const stream = (caller, key, path, calls = null) => {
    const s = streamIn(path);
    out[caller].latest.set(key, s);
    const ids = [...s.ids];
    // A call that died before its session began is in the count alone.
    while (ids.length < (calls ?? 0)) ids.push(null);
    for (const session of ids) keep(caller, s.at, () => ({ session, usd: null }));
  };
  for (const state of states) {
    for (const { id, at, kept, row } of deciderRuns(state)) {
      keep('decider', at, () => (kept ? resultIn(read(join(state, 'decider', `${id}.json`))) : { session: null, usd: Number.isFinite(row.cost) ? row.cost : null }));
    }
    for (const id of resultIds(state, 'follow', followAt)) keep('follow-steps', followAt(id), () => resultIn(read(join(state, 'follow', `${id}.json`))));

    const looks = join(state, 'investigators');
    for (const n of names(looks)) {
      if (!n.endsWith('.json') || /\.(?:settings|result)\.json$/.test(n)) continue;
      const at = mtime(join(looks, n));
      const call = resultIn(read(join(looks, n)));
      out.investigator.latest.set(join(canon(looks), basename(n, '.json')), { ids: new Set(call.session ? [call.session] : []), at });
      keep('investigator', at, () => call);
    }

    const triage = join(state, 'triage');
    for (const n of names(triage)) {
      if (!n.endsWith('.log')) continue;
      const path = join(triage, n);
      const ticket = basename(n, '.log');
      const key = join(canon(triage), ticket);
      // A log last written before the window is not read: it holds no call in it, and overwrote none.
      if (mtime(path) >= since) stream('triage', key, path, callsLeft(state, ticket));
      else out.triage.latest.set(key, { ids: new Set(), at: mtime(path) });
    }
  }
  for (const dir of projects) {
    const path = loginProbeLog(usage, loginOf(dirname(dir)));
    if (existsSync(path)) stream('usage probe', canon(dir), path);
  }
  return out;
}

// Every decider call the state folders `states` hold, whenever it was made, with what its session row says
// of its inputs and verdict: [{ caller, at, fingerprint, version, verdict }], each of the last three null
// where its row is from before rows held them, or its result file has no row.
export const deciderCalls = (states) => states.flatMap(deciderRuns).map(({ at, row }) => (
  { caller: row?.caller ?? 'decider', at, fingerprint: row?.fingerprint ?? null, version: row?.fingerprint_version ?? null, verdict: row?.verdict ?? null }));

// How long after its session's last line a call's own record may still be written.
const WRITE_LAG_MS = 60 * 1000;

// Why the record of `session` ({ id, at, end, records }, `records` recordOf's) is no longer there to count,
// or null where it is, or where nothing says it went: its folder or its key's record was removed, its
// key's record is a later call's, or it is older than every record its caller still has. A kept record
// that names no session (its call stopped before it gave one) is a later call's where it was written
// after this session ended, and else may be this one's, so it is compared.
export function lostRecord(caller, { id, at, end, records }, recs) {
  const { ids, latest, oldest } = recs[caller];
  if (ids.has(id)) return null;
  if (records && !records.some((p) => RECORDED[caller].latest ? latest.has(p) : existsSync(p))) return 'removed';
  if (!RECORDED[caller].latest) return at < oldest ? 'removed' : null;
  if (!records) return null;
  return records.map((p) => latest.get(p)).filter(Boolean)
    .every((kept) => (kept.ids.size ? kept.at > at : kept.at > end + WRITE_LAG_MS)) ? 'overwritten' : null;
}
