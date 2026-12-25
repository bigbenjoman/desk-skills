#!/usr/bin/env node
// What desk's control-plane model calls cost, per caller and per day: the headless calls made outside a
// worker's session (the decider, triage, follow-steps, investigators, epic planning, the dispute judge,
// review-miss learning, the usage probe, and any other headless session), from the session transcripts
// of every Claude login, and the Codex exec calls made outside a worker's session, from every Codex
// login's session logs. Triage runs on Codex, and ran on Claude before: its row holds both.
//
//   node control-plane-report.mjs [--since <YYYY-MM-DD> [--until <YYYY-MM-DD>]]      the last 14 days by default
//
// A call is one session, told apart by cache-report.mjs callerOf, its subagents' requests its own (a
// subagent's transcript filed beside its session's too, by the session its lines name), and it counts whole
// on the local day it started. Dollars are API-equivalent at list prices. Each caller's day
// is then checked against the caller's own records (control-plane-records.mjs) and reads:
//   reconciled       the counts match and, where the records hold dollars, they are within GAP of each other
//   not reconciled   they do not, with both figures
//   pruned           a record of one of the day's calls was overwritten or removed, so nothing is compared
//   unknown          the caller keeps no record of its calls' cost
// A day with no transcript of any kind under any login reads `missing`, never zero, and one with Codex
// logs alone reads so for its Claude callers, and still has a triage row where one of those logs is triage's.
//
// Below the dollars it counts the calls that repeat: those whose recorded fingerprint of their inputs an
// earlier call of the same caller had, and whether the verdict was the same (call-fingerprint.mjs
// repeatVerdicts). The decider records one per call, and triage one per run (triage-runs.mjs). It only reads.
import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { localDay } from './batch-state.mjs';
import { CALLERS, callerOf, firstPrompt, isSubagentFile, keepRequest, requestOf, requestUsd, round6, sessionOfFile, span, table, textOf, transcriptCaller, transcripts, usd, windowsFromArgs, worktreeDirs } from './cache-report.mjs';
import { projectsDirs } from './claude-logins.mjs';
import { logText, reviewCallsPath, rolloutLogs, rolloutName, userPrompts } from './codex-usage.mjs';
import { repeatVerdicts } from './call-fingerprint.mjs';
import { RECORDED, canon, codexTriageRecord, deciderCalls, isTriagePrompt, lostRecord, readRecords, recordOf } from './control-plane-records.mjs';
import { clipText } from './cut-text.mjs';
import { triageCalls } from './triage-runs.mjs';
import { jsonEvents, jsonlRows } from './jsonl-rows.mjs';
import { CODEX_PROBE_PROMPT, DIAGNOSIS_OPENING, JUDGE_OPENING } from './prompt-openings.mjs';
import { codexTurns, codexUseDirs } from './subscription-use.mjs';
import { stateDirs, usageDir } from './usage-pace.mjs';

const DAYS = 14;
// The largest gap between a day's transcript and recorded dollars that still reconciles, as a share of
// the recorded ones.
const GAP = 0.05;
// How long after a call's last logged line its record may be written. A log last written this long before
// the window is still read, so the record of a call that ended just before it is known for that call's.
const LAG_MS = 5 * 60 * 1000;
// A worker's use is on its own ledger line, and a person's session is no control-plane call.
const NOT_OURS = new Set(['worker', 'interactive', 'subagent']);
const OURS = CALLERS.filter((c) => !NOT_OURS.has(c));

const dayOf = (ms) => localDay(new Date(ms));
// Every local day of a window, by the calendar.
export function daysOf({ from, to }) {
  const out = [];
  for (const d = new Date(from); d.getTime() < to; d.setDate(d.getDate() + 1)) out.push(localDay(d));
  return out;
}
const firstLine = (text) => clipText(String(text).split('\n').map((l) => l.trim()).find(Boolean) ?? '(no prompt)', 120);
// How much of a transcript is read at a time.
const CHUNK = 1 << 20;

// ---- the transcripts -----------------------------------------------------------------------------
// The lines of the file at `path`, read `chunk` bytes at a time, so only a chunk and the line it ends in
// are held. A file that cannot be read has none.
function* fileLines(path, chunk = CHUNK) {
  let fd;
  try { fd = openSync(path, 'r'); } catch { return; }
  try {
    const buf = Buffer.alloc(chunk);
    let rest = [];
    for (let n; (n = readSync(fd, buf, 0, chunk, null)) > 0;) {
      const got = buf.subarray(0, n);
      let from = 0;
      for (let nl; (nl = got.indexOf(10, from)) !== -1; from = nl + 1) {
        rest.push(got.subarray(from, nl));
        yield Buffer.concat(rest).toString('utf8');
        rest = [];
      }
      // A copy, since the next read reuses the buffer.
      if (from < n) rest.push(Buffer.from(got.subarray(from)));
    }
    yield Buffer.concat(rest).toString('utf8');
  } catch { /* a read that fails ends the file */ } finally { closeSync(fd); }
}
// Whether `lines` hold all transcriptCaller reads, so the rest of a worker's long transcript is not parsed.
const told = (lines) => !!firstPrompt(lines) && ['cwd', 'entrypoint'].every((k) => lines.some((d) => !d.isSidechain && d[k]));
// The lines a transcript's caller is read from: the first of each kind, kept in their order.
const HEAD = [(d) => !d.isSidechain && d.type === 'user' && textOf(d.message?.content), (d) => !d.isSidechain && d.cwd, (d) => !d.isSidechain && d.entrypoint, (d) => d.cwd, (d) => d.entrypoint];

// One transcript, a line at a time, folded as it is read: its caller (`caller` where its session's is
// already known), and for a control-plane caller its first prompt, folder, first and last time, requests
// and how many lines are not JSON. Every line's timestamps go to `see`, a worker's and a person's too.
// `sidechainOnly` is whether every line that says is a sidechain's: a subagent's transcript filed beside
// its session's (agent-<id>.jsonl) rather than under <session>/subagents/, `sessionId` the session its
// lines name. It has no prompt of its session's own, so read as a session it would be one with
// "(no prompt)" in the main checkout, never the subagent of its caller it is.
function readTranscript(file, { sub, caller, worktrees, see, chunk }) {
  const head = [], found = HEAD.map(() => false);
  const t = { caller, head, user: null, timed: false, at: Infinity, end: -Infinity, requests: [], bad: 0, sessionId: null, sidechainOnly: false };
  let side = false, main = false;
  // A subagent's own lines name no caller: with its session's transcript gone, its folder still tells a worker's.
  const name = () => (sub ? callerOf({ cwd: head.find((d) => d.cwd)?.cwd, entrypoint: head.find((d) => d.entrypoint)?.entrypoint }, worktrees) : transcriptCaller(head, worktrees));
  for (const l of fileLines(file, chunk)) {
    see(l);
    if (NOT_OURS.has(t.caller) || !l.trim()) continue;
    let d;
    try { d = JSON.parse(l); } catch { t.bad += 1; continue; }
    if (!d || typeof d !== 'object') continue;
    if ('isSidechain' in d) { if (d.isSidechain) side = true; else main = true; }
    if (!t.sessionId && d.sessionId) t.sessionId = d.sessionId;
    if (found.includes(false)) {
      const kinds = HEAD.map((k, i) => !found[i] && !!k(d));
      if (kinds.some(Boolean)) { head.push(d); kinds.forEach((k, i) => { found[i] ||= k; }); }
    }
    if (!t.user && d.type === 'user') t.user = d;
    const at = Date.parse(d.timestamp);
    if (Number.isFinite(at)) { t.timed = true; t.at = Math.min(t.at, at); t.end = Math.max(t.end, at); }
    const r = requestOf(d);
    if (r) t.requests.push(r);
    if (!t.caller && (sub ? found[3] && found[4] : told(head))) t.caller = name();
  }
  t.sidechainOnly = side && !main;
  t.caller ||= name();
  return t;
}

// Every control-plane session in the window, across the transcript folders `dirs`, each transcript read
// `chunk` bytes at a time.
//   -> { sessions: [{ id, caller, at, end, day, usd, unpriced, prompt, cwd, records }], started: Map(id -> the
//        day it started, for those that started outside the window too), seen: Set of the days any
//        transcript has a line on, skipped }
export function controlSessions({ dirs, window, worktrees, chunk = CHUNK }) {
  const sessions = new Map();
  const requests = new Map();
  const callers = new Map();
  const seen = new Set();
  let skipped = 0;
  const minutes = new Set();
  const see = (text) => {
    for (const [, iso] of text.matchAll(/"timestamp":"([^"]+)"/g)) {
      const minute = iso.slice(0, 16); // cut-ok: a timestamp's minute
      if (minutes.has(minute)) continue;
      minutes.add(minute);
      const at = Date.parse(iso);
      if (Number.isFinite(at)) seen.add(dayOf(at));
    }
  };
  const files = [...new Set(dirs)].flatMap((projects) => transcripts(projects).map((file) => ({ file, projects })))
    .filter(({ file }) => { try { return statSync(file).mtimeMs >= window.from - LAG_MS; } catch { return false; } });
  // A session's own transcript before its subagents', which are counted under it. One filed beside its
  // session's is found a subagent's only once read, so it is read again as one after the rest.
  const queue = [...files.filter((f) => !isSubagentFile(f.file)), ...files.filter((f) => isSubagentFile(f.file))];
  const later = [];
  for (let i = 0; i < queue.length + later.length; i += 1) {
    const { file, projects, of } = i < queue.length ? queue[i] : later[i - queue.length];
    // Its session is the one its lines name, as interactive-usage.mjs reads it, else its file's.
    const id = of ?? sessionOfFile(file);
    const sub = !!of || isSubagentFile(file);
    // A second read's timestamps were all seen on its first.
    const t = readTranscript(file, { sub, caller: sub ? callers.get(id) : null, worktrees, see: of ? () => {} : see, chunk });
    if (!sub && t.sidechainOnly) { later.push({ file, projects, of: t.sessionId ?? id }); continue; }
    const { caller, at, end } = t;
    callers.set(id, caller);
    if (NOT_OURS.has(caller)) continue;
    skipped += t.bad;
    const prompt = sub ? textOf(t.user?.message?.content) : firstPrompt(t.head);
    // A file with no prompt and no request (a title, a snapshot) is no call.
    if (!t.timed || (!prompt && !t.requests.length)) continue;
    if (!sessions.has(id)) {
      const cwd = t.head.find((d) => d.cwd)?.cwd ?? '';
      // One with no prompt is told by what started it, so its caller can still be named.
      const said = prompt.trim() ? firstLine(prompt) : `(no prompt, entrypoint ${t.head.find((d) => d.entrypoint)?.entrypoint ?? 'unknown'})`;
      sessions.set(id, { id, caller, at, end, usd: 0, unpriced: 0, prompt: said, cwd, records: recordOf({ caller, prompt, cwd, projects }) });
    }
    const s = sessions.get(id);
    s.at = Math.min(s.at, at);
    s.end = Math.max(s.end, end);
    for (const r of t.requests) keepRequest(requests, r, { s });
  }
  for (const { r, s } of requests.values()) {
    const u = requestUsd(r);
    if (u) s.usd += u.total; else s.unpriced += 1;
  }
  const all = [...sessions.values()].map((s) => ({ ...s, day: dayOf(s.at) })).sort((a, b) => a.at - b.at);
  return { seen, skipped, started: new Map(all.map((s) => [s.id, s.day])), sessions: all.filter((s) => s.at >= window.from && s.at < window.to) };
}

// ---- Codex ---------------------------------------------------------------------------------------
const PERSONS = /cli|tui|vscode|desktop/i;

// One Codex session log, `name` its rolloutName: { id, cwd, at, end, prompt, opening, asked, person, usd },
// or null with no start to date it by. `id` is the one triage records (codex-usage.mjs reviewCallEvidence),
// `asked` the whole prompt of a triage call, `usd` null where no token reading prices the whole of it, and
// `person` whether the log says it was an interactive session; one that does not say is taken as a call,
// never dropped.
function codexSession(text, name) {
  const lines = jsonEvents(text);
  const meta = lines.find((e) => e.type === 'session_meta')?.payload ?? {};
  const times = lines.map((e) => Date.parse(e.timestamp)).filter(Number.isFinite);
  if (!times.length) return null;
  const prompts = userPrompts(lines);
  const { id, cwd, turns } = codexTurns(text, { from: -Infinity, to: Infinity });
  const says = `${typeof meta.source === 'string' ? meta.source : ''} ${meta.originator ?? ''}`;
  const asked = prompts.find(isTriagePrompt) ?? null;
  return { id: id ?? name, cwd, at: times[0], end: times.at(-1), person: !/exec/i.test(says) && PERSONS.test(says), asked,
    opening: asked ? 'triage' : prompts.some((p) => p.startsWith(JUDGE_OPENING)) ? 'dispute judge' : prompts.some((p) => p.startsWith(DIAGNOSIS_OPENING)) ? 'fix diagnosis' : null,
    // The instructions and environment Codex puts before the prompt are its own.
    prompt: firstLine(prompts.find((p) => !/^(?:<|# AGENTS\.md)/.test(p)) ?? ''),
    usd: turns.every((x) => x.usd != null) ? sum(turns.map((x) => x.usd)) || null : null };
}

const isIn = (cwd, dir) => `${cwd}/`.startsWith(`${dir}/`);
// The session log, of those in `logs` no row has yet, that the review-calls row `row` written at `at` is of,
// or undefined. A row that names none (it could not tell which was its own, or is from before rows did)
// takes its login's latest in its checkout to end just before it, or for a probe, which ran in its caller's
// folder, its login's latest probe. Triage writes no such row, so its logs are never one's.
function logOf(row, at, logs) {
  const free = logs.filter((s) => !s.role && s.opening !== 'triage');
  if ('log' in row) return free.find((s) => s.name === row.log);
  return free.filter((s) => (!row.dir || canon(s.dir) === canon(row.dir)) && s.end <= at + 1000 && at - s.end <= LAG_MS
    && (isIn(canon(s.cwd), canon(String(row.checkout))) || (row.role === 'probe' && s.prompt === CODEX_PROBE_PROMPT))).sort((a, b) => b.end - a.end)[0];
}

// Every Codex exec call in the window made outside a worker's session: each session log of the Codex folders
// `dirs`, then each row of the review-calls logs (codex-usage.mjs logReviewCall) whose session log is gone.
// A call is a worker's where its row says so or, with no row to say, where it ran in one of `worktrees`,
// unless its prompt is a control-plane caller's. A call is triage's by its prompt, or by its id being in
// triage's records (`recs`, readRecords'), and is kept apart from the rest.
//   -> { calls: [{ caller, at, day, usd, prompt, cwd }], triage: [{ id, at, end, day, usd, records }],
//        started: Map(id -> the day it started, for triage's outside the window too), workers: how many were
//        left to the workers, seen: Set of the days any session log started on, a person's too }
export function codexCalls({ dirs, states, window, worktrees, recs }) {
  const inWindow = (ms) => ms >= window.from && ms < window.to;
  const every = dirs.flatMap((dir) => (rolloutLogs(dir) ?? []).map((l) => ({ ...l, dir }))).filter(({ st }) => st.mtimeMs >= window.from - LAG_MS)
    .flatMap(({ path, st, dir }) => { const name = rolloutName(path), s = codexSession(logText(path, st.size, true), name); return s ? [{ ...s, dir, name }] : []; });
  const logs = every.filter((s) => !s.person);
  for (const s of logs) if (recs.triage.ids.has(s.id)) s.opening = 'triage';
  const unlogged = [];
  // The rows that name their log first, so one that names none cannot take it.
  for (const row of states.flatMap((s) => jsonlRows(reviewCallsPath(s))).sort((a, b) => ('log' in b) - ('log' in a))) {
    const at = Date.parse(row.at);
    if (!(at >= window.from)) continue;
    const said = { role: row.role ?? 'review', worker: row.worker };
    const own = logOf(row, at, logs);
    if (own) Object.assign(own, said);
    else unlogged.push({ cwd: String(row.cwd ?? row.checkout ?? ''), at, opening: null, ...said, prompt: '(its session log is gone)', usd: null });
  }
  const all = [...logs, ...unlogged].filter((s) => inWindow(s.at));
  const ours = all.filter((s) => s.opening || !(s.worker ?? worktrees.some((d) => isIn(s.cwd, d))));
  const triaged = (s) => s.opening === 'triage';
  return { workers: all.length - ours.length, seen: new Set(every.map((s) => dayOf(s.at))),
    started: new Map(logs.filter(triaged).map((s) => [s.id, dayOf(s.at)])),
    triage: ours.filter(triaged).map((s) => ({ id: s.id, at: s.at, end: s.end, day: dayOf(s.at), usd: s.usd, records: codexTriageRecord(s.asked ?? '', recs) })),
    calls: ours.filter((s) => !triaged(s)).map((s) => ({ caller: `codex: ${s.opening ?? s.role ?? 'other'}`, at: s.at, day: dayOf(s.at), usd: s.usd, prompt: s.prompt, cwd: s.cwd })).sort((a, b) => a.at - b.at) };
}

// ---- the check -----------------------------------------------------------------------------------
const sum = (xs) => xs.reduce((n, x) => n + x, 0);

// One caller's day: `sessions` its transcript sessions, `calls` what its records hold of the day.
//   -> { state: 'reconciled' | 'not reconciled' | 'pruned' | 'unknown', why, recorded: { calls, usd } | null }
export function reconcile(caller, sessions, calls, recs) {
  if (!RECORDED[caller]) return { state: 'unknown', why: null, recorded: null };
  const lost = sessions.map((s) => lostRecord(caller, s, recs)).filter(Boolean);
  if (lost.length) {
    const n = (w) => lost.filter((x) => x === w).length;
    return { state: 'pruned', recorded: null, why: `the record of ${lost.length} of ${sessions.length} call(s) ${['overwritten', 'removed'].filter(n).map((w) => `${w}${n(w) < lost.length ? ` (${n(w)})` : ''}`).join(' or ')}` };
  }
  const costed = calls.filter((c) => c.usd != null);
  const recorded = { calls: calls.length, usd: RECORDED[caller].usd && costed.length ? sum(costed.map((c) => c.usd)) : null };
  const why = [];
  if (sessions.length !== calls.length) why.push(`${sessions.length} call(s) in transcripts, ${calls.length} recorded`);
  if (RECORDED[caller].usd) {
    const spent = sum(sessions.map((s) => s.usd));
    const uncosted = calls.length - costed.length;
    // Rounded, so a gap of exactly GAP is not past it by a float's last digit.
    if (round6(Math.abs(spent - (recorded.usd ?? 0))) > round6(GAP * (recorded.usd ?? 0))) why.push(`${usd(spent)} in transcripts, ${recorded.usd == null ? 'no cost' : usd(recorded.usd)} recorded`);
    if (why.length && uncosted) why.push(`${uncosted} recorded with no cost`);
  }
  return { state: why.length ? 'not reconciled' : 'reconciled', why: why.join('; ') || null, recorded };
}

// The report's rows: a day, then each caller with a call in its transcripts or its records.
// `missing` is a day with no transcript or session log at all, `claude` whether it has a Claude transcript.
//   -> { window, days: [{ day, missing, claude, rows: [{ caller, calls, usd, unpriced, check }] }], repeats
//        (repeatVerdicts'), other, workers, skipped }
export function controlPlane({ window, dirs = projectsDirs(), worktrees = worktreeDirs(), codexDirs = codexUseDirs(), usage = usageDir(), states = statesHere(usage), chunk }) {
  const { sessions, started, seen, skipped } = controlSessions({ dirs, window, worktrees, chunk });
  const recs = readRecords({ states, projects: [...new Set(dirs)], usage, from: window.from });
  const codex = codexCalls({ dirs: codexDirs, states, window, worktrees, recs });
  // A recorded call is on its transcript's day where there is one, so a call over midnight is on one day.
  const recorded = (caller, day) => (recs[caller]?.calls ?? []).filter((c) => (started.get(c.session) ?? codex.started.get(c.session) ?? dayOf(c.at)) === day);
  const days = daysOf(window).map((day) => {
    const rows = OURS.flatMap((caller) => {
      const onCodex = caller === 'triage' ? codex.triage.filter((s) => s.day === day) : [];
      if (!seen.has(day) && !onCodex.length) return [];
      const mine = [...sessions.filter((s) => s.day === day && s.caller === caller), ...onCodex];
      const calls = recorded(caller, day);
      if (!mine.length && !calls.length) return [];
      const costed = mine.filter((s) => s.usd != null);
      return [{ caller, calls: mine.length, usd: mine.length && !costed.length ? null : sum(costed.map((s) => s.usd)), unpriced: sum(mine.map((s) => s.unpriced ?? 0)), uncosted: mine.length - costed.length, check: reconcile(caller, mine, calls, recs) }];
    });
    const ran = codex.calls.filter((c) => c.day === day);
    for (const caller of [...new Set(ran.map((c) => c.caller))].sort()) {
      const mine = ran.filter((c) => c.caller === caller);
      const costed = mine.filter((c) => c.usd != null);
      rows.push({ caller, calls: mine.length, usd: costed.length ? sum(costed.map((c) => c.usd)) : null, unpriced: 0, uncosted: mine.length - costed.length, check: reconcile(caller, mine, [], recs) });
    }
    return { day, missing: !seen.has(day) && !codex.seen.has(day), claude: seen.has(day), rows };
  });
  return { window, days, repeats: repeatVerdicts([...deciderCalls(states), ...triageCalls(states)], window), other: [...sessions.filter((s) => s.caller === 'other'), ...codex.calls.filter((c) => c.caller === 'codex: other')], workers: codex.workers, skipped };
}
// Every repo's and batch's state folder on this computer, archived batches' too; outside a configured repo,
// with no current one.
function statesHere(usage) { try { return stateDirs({ archived: true }); } catch { return stateDirs({ self: usage, archived: true }); } }

// ---- the text ------------------------------------------------------------------------------------
// A row's dollars: `unknown` where nothing prices them, and with a `+` where only some of it is priced.
const dollars = (r) => (r.usd == null || (r.unpriced && !r.usd) ? 'unknown' : `${usd(r.usd)}${r.unpriced || r.uncosted ? '+' : ''}`);

export function reportText(rep) {
  const cells = [], checks = [];
  for (const d of rep.days) {
    const add = (row, check) => { cells.push([cells.some((c) => c[0] === d.day) ? '' : d.day, ...row]); checks.push(check); };
    if (!d.claude) add(['-', '-', '-', '-', '-'], `missing: no ${d.missing ? '' : 'Claude '}transcript under any login`);
    else if (!d.rows.length) add(['-', 0, '-', '-', '-'], 'no control-plane calls');
    for (const r of d.rows) {
      const { state, why, recorded } = r.check;
      add([r.caller, r.calls, dollars(r), recorded?.calls ?? '-', recorded?.usd == null ? '-' : usd(recorded.usd)], why ? `${state}: ${why}` : state);
    }
  }
  const [head, ...lines] = table(['day', 'caller', 'calls', '$', 'recorded', 'recorded $'], cells);
  const rows = rep.days.flatMap((d) => d.rows);
  // A caller's dollars a day are over the days its own kind of session was there to read.
  const claudeDays = rep.days.filter((d) => d.claude).length, anyDays = rep.days.filter((d) => !d.missing).length;
  const totals = [...new Set(rows.map((r) => r.caller))].map((caller) => {
    const mine = rows.filter((r) => r.caller === caller);
    const priced = mine.filter((r) => r.usd != null);
    const all = { usd: priced.length ? sum(priced.map((r) => r.usd)) : null, unpriced: sum(mine.map((r) => r.unpriced)), uncosted: sum(mine.map((r) => r.uncosted ?? 0)) };
    const read = caller === 'triage' || caller.startsWith('codex: ') ? anyDays : claudeDays;
    return [caller, '', sum(mine.map((r) => r.calls)), dollars(all), read && all.usd != null ? dollars({ ...all, usd: all.usd / read }) : '-'];
  });
  const at = (ms) => `${dayOf(ms)} ${new Date(ms).toTimeString().slice(0, 5)}`; // cut-ok: a time of day
  return [`CONTROL-PLANE SPEND ${span(rep.window)}: headless calls outside workers, each on the local day it started; dollars are API-equivalent at list prices`,
    `${head}  reconciliation`, ...lines.map((l, i) => `${l}  ${checks[i]}`),
    ...(totals.length ? [`By caller, over the ${claudeDays} day(s) with ${claudeDays === anyDays ? 'transcripts' : `Claude transcripts, or for Codex and triage the ${anyDays} with any`}`, ...table(['caller', '', 'calls', '$', '$ a day'], totals)] : []),
    ...(rep.repeats.length ? ['Repeat verdicts: recorded calls given the same inputs as an earlier call of the same caller, by input fingerprint',
      ...table(['caller', '', 'calls', 'first', 'repeats', 'same verdict', 'changed', 'no verdict', 'unknown'],
        rep.repeats.map((r) => [r.caller, '', r.calls, r.first, r.repeats, r.same, r.changed, r.unjudged, r.unknown])),
      ...(rep.repeats.some((r) => r.unknown) ? ['  (unknown: recorded with no fingerprint, so it may be a first call or a repeat)'] : []),
      ...(rep.repeats.some((r) => r.caller === 'triage') ? ['  (triage: a call is a run of the ticket, of one or two passes, its fingerprint the ticket\'s inputs and its verdict the lane and the size triage estimated)']: [])] : []),
    ...(rep.other.length ? ['Other sessions, by the first line of the prompt', ...rep.other.map((s) => `  ${at(s.at)}  ${dollars({ usd: s.usd, unpriced: s.unpriced ?? 0 })}  ${s.prompt}  (${s.cwd || 'no folder'})`)] : []),
    ...(rows.some((r) => r.unpriced || r.uncosted) ? ['  ($ with a + leaves out a request on a model with no price, or a Codex call with no reading of its cost)'] : []),
    ...(rep.workers ? [`  (${rep.workers} Codex call(s) left out as a worker's: their record says so, or has no word on it and they ran in a worktrees folder)`] : []),
    ...(rep.skipped ? [`  (skipped ${rep.skipped} line(s) that are not JSON)`] : [])].join('\n');
}

// ---- CLI ---------------------------------------------------------------------------------------
// The window the arguments ask for, or null: the last DAYS local days, today included, with none.
export function windowOf(argv, now = Date.now()) {
  if (argv.length) { const ws = windowsFromArgs(argv, now); return ws?.length === 1 ? ws[0] : null; }
  const from = new Date(now);
  from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() - (DAYS - 1));
  return { name: 'window', from: from.getTime(), to: now + 1 };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  const window = windowOf(process.argv.slice(2));
  if (!window) { console.error('usage: control-plane-report.mjs [--since <YYYY-MM-DD> [--until <YYYY-MM-DD>]]'); process.exit(2); }
  console.log(reportText(controlPlane({ window })));
}
