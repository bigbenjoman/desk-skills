// What each control-plane caller recorded of its own calls, for control-plane-report.mjs to check the
// session transcripts against:
//   decider        <state>/decider/<id>.json (claude's JSON result) and the session rows of decider.jsonl
//   follow-steps   <state>/follow/<KEY>-<ms>.json
//   investigator   <state>/investigators/<issue id>.json, which a later look at the same issue overwrites
//   triage         <state>/triage/<KEY>.log (every pass's stream) and <KEY>.calls (how many it made), which
//                  the ticket's next triage overwrites; counts only
//   usage probe    <usage dir>/probe[.<login>].log, the login's latest probe alone; counts only
// No other caller records its calls' cost. Nothing here reads a transcript, so the two stay independent.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { callsLeft } from './batch-state.mjs';
import { loginOf } from './claude-logins.mjs';
import { readDeciderLog } from './decider.mjs';
import { loginProbeLog } from './usage-probe.mjs';

// Each caller's check: whether its records hold dollars, and whether it keeps only the latest record
// per key (a ticket, a login, a Sentry issue).
export const RECORDED = {
  decider: { usd: true, latest: false },
  'follow-steps': { usd: true, latest: false },
  investigator: { usd: true, latest: true },
  triage: { usd: false, latest: true },
  'usage probe': { usd: false, latest: true },
};

const canon = (p) => { try { return realpathSync(p); } catch { return p; } };
const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
const mtime = (p) => { try { return statSync(p).mtimeMs; } catch { return NaN; } };
const names = (dir) => { try { return readdirSync(dir); } catch { return []; } };

// Where a transcript's session was recorded: `key` names the record of a caller that keeps one per key,
// `dir` the folder it is in. Read from its prompt (the state folder and ticket each prompt names), its
// working folder (an investigator's `<issue id>.tree`) or its login (`projects`, where its transcript
// is). -> { key, dir }, each null where the session does not say.
export function recordOf({ caller, prompt, cwd, projects }) {
  const none = { key: null, dir: null };
  const at = (dir, name) => ({ key: join(canon(dir), name), dir });
  if (caller === 'usage probe') return { key: canon(projects), dir: null };
  if (caller === 'investigator') return cwd.endsWith('.tree') ? at(dirname(cwd), basename(cwd, '.tree')) : none;
  if (caller === 'triage') {
    const m = /Write ONLY this JSON to (.+\/triage)\/([^/\n]+?)(?:\.challenge)?\.json\b/.exec(prompt);
    return m ? at(m[1], m[2]) : none;
  }
  const state = caller === 'decider' ? /files in the batch state directory \(([^)\n]+)\)/.exec(prompt)?.[1]
    : caller === 'follow-steps' ? /desk's state and logs under ([^,\n]+)/.exec(prompt)?.[1] : null;
  return state ? { key: null, dir: join(state, caller === 'decider' ? 'decider' : 'follow') } : none;
}

// The last result event in a call's `--output-format json` output: { session, usd }, each null where the
// call left none (it was stopped, or is still running).
function resultIn(text) {
  for (const l of text.split('\n').reverse()) {
    let d = null;
    try { d = JSON.parse(l); } catch { continue; }
    if (d?.type === 'result') return { session: d.session_id ?? null, usd: Number.isFinite(d.total_cost_usd) ? d.total_cost_usd : null };
  }
  return { session: null, usd: null };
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

const DECIDER_FILE = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/;
const deciderAt = (id) => { const m = DECIDER_FILE.exec(id); return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : NaN; };
const followAt = (id) => Number(/-(\d{12,})$/.exec(id)?.[1] ?? NaN);
const DAY_MS = 24 * 60 * 60 * 1000;

// Every caller's records from `from` (ms) on, across the state folders `states`, and each login's probe
// log for the transcript folders `projects`.
//   -> { <caller>: { calls: [{ session, at, usd }], oldest, latest: Map(key -> { ids, at }) } }
// `calls` is one entry per call recorded, `session` null where the record names none and `usd` null
// where it has no cost. `oldest` is when the caller's earliest record still kept was made, in or out of
// the window, and `latest` the session ids and start of each key's one kept record.
export function readRecords({ states, projects, usage, from }) {
  const out = Object.fromEntries(Object.keys(RECORDED).map((c) => [c, { calls: [], oldest: Infinity, latest: new Map() }]));
  // A session that began just before the window is dated by its transcript, so its record is read too.
  const since = from - DAY_MS;
  const keep = (caller, at, call) => {
    if (!Number.isFinite(at)) return;
    out[caller].oldest = Math.min(out[caller].oldest, at);
    if (at >= since) out[caller].calls.push({ at, ...call() });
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
    const files = (kind, at) => names(join(state, kind)).filter((n) => n.endsWith('.json')).map((n) => basename(n, '.json'))
      .filter((id) => Number.isFinite(at(id)));
    const deciders = files('decider', deciderAt);
    for (const id of deciders) keep('decider', deciderAt(id), () => resultIn(read(join(state, 'decider', `${id}.json`))));
    // A session row stands in for a result file since removed.
    for (const r of readDeciderLog(state)) {
      if (r.kind === 'session' && !deciders.includes(r.id)) keep('decider', deciderAt(r.id), () => ({ session: null, usd: Number.isFinite(r.cost) ? r.cost : null }));
    }
    for (const id of files('follow', followAt)) keep('follow-steps', followAt(id), () => resultIn(read(join(state, 'follow', `${id}.json`))));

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

// Why the record of `session` ({ id, at, key, dir }) is no longer there to count, or null where it is, or
// where nothing says it went: its folder or its key's record was removed, its key's record is a later
// call's, or it is older than every record its caller still has. A kept record that names no session (a
// call stopped before its result) may be this one's, so it is compared, not called overwritten.
export function lostRecord(caller, session, recs) {
  const { latest, oldest } = recs[caller];
  if (session.dir && !existsSync(session.dir)) return 'removed';
  if (!RECORDED[caller].latest) return session.at < oldest ? 'removed' : null;
  if (!session.key) return null;
  const kept = latest.get(session.key);
  if (!kept) return 'removed';
  return kept.ids.size && !kept.ids.has(session.id) && kept.at > session.at ? 'overwritten' : null;
}
