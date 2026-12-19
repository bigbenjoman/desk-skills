// The findings log and the filing step's run log (desk-findings.mjs), importing only modules that
// import node's alone, so the modules that record a finding never load desk-findings.mjs and its live
// deps, which load them.
//
// <state>/findings.jsonl holds one JSON line per defect: what happened, its evidence (ticket, PR, pass
// line, file:line) and a suggested fix. <state>/findings-runs.jsonl holds every action and run the
// filing step took.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { cutText } from './cut-text.mjs';
import { jsonEvents } from './jsonl-rows.mjs';
import { parsedFile } from './parse-cache.mjs';

export const DAY_MS = 24 * 60 * 60 * 1000;
// A finding's fields, clamped as it is read, so one finding cannot fill a run's prompt.
const MAX_TEXT = 600, MAX_EVIDENCE = 8, MAX_EVIDENCE_TEXT = 200;

export const findingsPath = (dir) => join(dir, 'findings.jsonl');
export const runsPath = (dir) => join(dir, 'findings-runs.jsonl');

// Parsed once while the file is unchanged (parse-cache.mjs); each read takes its own shallow copies.
const readLines = (path) => (existsSync(path) ? parsedFile('findings log', path, () => jsonEvents(readFileSync(path, 'utf8'))).map((e) => ({ ...e })) : []);
export const append = (path, entries) => {
  if (!entries.length) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
};
export const clean = (s, max = Infinity) => cutText(String(s ?? '').replace(/\s+/g, ' ').trim(), max);

// One `DESK_FINDING:` payload: {ok, finding: {what, evidence: [..], fix}} or {ok: false, why}.
export function parseFinding(raw) {
  let d;
  try { d = JSON.parse(String(raw ?? '').trim()); } catch { return { ok: false, why: 'not JSON' }; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, why: 'not a JSON object' };
  const what = clean(d.what, MAX_TEXT), fix = clean(d.fix, MAX_TEXT);
  const evidence = [].concat(d.evidence ?? []).map((e) => clean(e, MAX_EVIDENCE_TEXT)).filter(Boolean).slice(0, MAX_EVIDENCE); // cut-ok: a list
  if (!what) return { ok: false, why: 'no what' };
  if (!evidence.length) return { ok: false, why: 'no evidence' };
  if (!fix) return { ok: false, why: 'no fix' };
  return { ok: true, finding: { what, evidence, fix } };
}

// A finding as its log entry. The id is its content and ticket, so one a pass reads again is not logged
// twice; `id` replaces it where the finding is one of a kind whatever its evidence (cloud-worker.mjs staleDeskId).
export function findingEntry({ finding, source, ticket = null, at = new Date().toISOString(), id: given = null }) {
  const id = given ?? createHash('sha256').update(JSON.stringify([ticket, finding.what, finding.evidence, finding.fix])).digest('hex').slice(0, 12);
  return { id, at, source, ticket, ...finding };
}

// Whether the log at `dir` already holds the entry with id `id`.
export const hasFinding = (dir, id) => readLines(findingsPath(dir)).some((e) => e.id === id);

// Appends the entries the log does not already hold; returns those it appended.
export function addFindings(entries, dir) {
  const seen = new Set(readLines(findingsPath(dir)).map((e) => e.id));
  const fresh = entries.filter((e) => e?.id && !seen.has(e.id) && seen.add(e.id));
  append(findingsPath(dir), fresh);
  return fresh;
}

// A worker's `DESK_FINDING:` payloads (raw strings) as entries, and those that do not read, with why.
export function workerFindings(raws, { ticket, source = 'worker' }) {
  const entries = [], unreadable = [];
  for (const raw of raws) {
    const p = parseFinding(raw);
    if (p.ok) entries.push(findingEntry({ finding: p.finding, source, ticket }));
    else if (!unreadable.some((u) => u.raw === raw)) unreadable.push({ why: p.why, raw });
  }
  return { entries, unreadable };
}

// The batch-notes text for a DESK_FINDING line that did not read, so a dropped finding is seen.
export const unreadableNote = (u) => `DESK_FINDING not recorded (${u.why}): ${clean(u.raw, 200)}`;

// Every action and run the filing step recorded, oldest first.
export const readRuns = (dir) => readLines(runsPath(dir));
// The ids the step has filed or commented on.
export const handledIds = (runs) => new Set(runs.filter((r) => r.kind === 'filed' || r.kind === 'commented').flatMap((r) => r.ids ?? []));
// The findings no run has filed or commented on yet, oldest first.
export const waiting = (dir, runs = readRuns(dir)) => { const done = handledIds(runs); return readLines(findingsPath(dir)).filter((f) => f.id && !done.has(f.id)); };

// The last run with its actions: {at, repo, filed: [..], commented: [..], failed, left}, or null.
export function lastRun(dir) {
  const runs = readRuns(dir);
  const end = runs.findLast((r) => r.kind === 'run');
  if (!end) return null;
  const of = (k) => runs.filter((r) => r.run === end.run && r.kind === k);
  // A Jira ticket's admit is recorded after the run: each filed record carries how its admit went, and
  // the run the admits refused, with why.
  const admits = new Map(of('admit').map((a) => [a.key, a]));
  const withAdmit = (r) => { const a = admits.get(r.key); return a ? { ...r, admitted: a.admitted, ...(a.why ? { admit_refused: a.why } : {}) } : r; };
  const notAdmitted = [...admits.values()].filter((a) => !a.admitted).map((a) => ({ key: a.key, why: a.why }));
  return { ...end, filed: of('filed').map(withAdmit), commented: of('commented'), ...(end.admitting ? { not_admitted: notAdmitted } : {}) };
}

// An issue's label: its Jira key, or #<number> on GitHub.
export const refLabel = (c) => (c?.key ? c.key : `#${c?.number}`);

// How long a finding waits before desk-q's line names how many have and why the last run left them.
export const STALE_MS = 3 * DAY_MS;

// desk-q's line: the last run and what it did, and how many findings wait. [] with neither. Once any has
// waited over STALE_MS, it says how many and the last run's failure cause.
export function statusLines(dir, now = Date.now()) {
  const last = lastRun(dir);
  const all = waiting(dir);
  const n = all.length;
  if (!last && !n) return [];
  const stale = all.filter((f) => now - Date.parse(f.at) > STALE_MS).length;
  const cause = !last ? 'no run yet' : last.failed?.[0] ?? 'none recorded';
  const wait = n ? `${n} finding${n === 1 ? '' : 's'} waiting${stale ? `, ${stale} over 3 days (last run's failure: ${cause})` : ''}` : '';
  if (!last) return [`Desk findings: ${wait}, none filed yet`];
  const admitNote = (r) => (r.admitted === false ? ' (not admitted)' : r.admitted == null && last.admitting?.includes(r.key) ? ' (admitting)' : '');
  const did = [...last.filed.map((r) => `filed ${refLabel(r)}${admitNote(r)}`), ...last.commented.map((r) => `commented on ${refLabel(r)}`)];
  const hrs = Math.round((now - Date.parse(last.at)) / 3_600_000);
  const when = hrs < 1 ? 'under an hour ago' : hrs < 48 ? `${hrs}h ago` : `${Math.round(hrs / 24)}d ago`;
  const to = last.tracker === 'jira' ? ` to Jira ${last.project}` : last.repo ? ` to ${last.repo}` : '';
  return [`Desk findings: last filed ${when}${to}: ${did.length ? did.join(', ') : 'nothing filed'}${last.failed?.length && !stale ? ` (${last.failed[0]})` : ''}${wait ? ` · ${wait}` : ''}`];
}

// Whether the step is due at `now`: findings wait and no run ended in the last day.
export function due(dir, now = Date.now(), runs = readRuns(dir)) {
  const last = runs.findLast((r) => r.kind === 'run');
  if (last && now - Date.parse(last.at) < DAY_MS) return false;
  return waiting(dir, runs).length > 0;
}

// A filed ticket whose last admit was refused only for now (`retry`: intake busy, a usage limit, an admit
// that could not start) is admitted again by a later step once RETRY_ADMIT_MS has passed since that try:
// [{run, key}] due at `now`.
export const RETRY_ADMIT_MS = 60 * 60 * 1000;
export function retryDue(dir, now = Date.now(), runs = readRuns(dir)) {
  const last = new Map();
  for (const r of runs) if (r.kind === 'admit' && r.key) last.set(r.key, r);
  return [...last.values()].filter((r) => r.retry && !r.admitted && !(now - Date.parse(r.at) < RETRY_ADMIT_MS)).map((r) => ({ run: r.run, key: r.key }));
}
