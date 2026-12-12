// Worker sessions that repeat the same failure, in shadow: nothing here stops or changes a session. The
// pass's liveness check (pass/advance.mjs) reads each running worker's log, and the first time a session
// has run one command that failed with the same error REPEATS times, a line goes in the batch state
// folder's no-progress.jsonl (pass/liveness.mjs recordNoProgress):
//   { at, ticket, session, run, size, stage, start_stage, turn, minutes, usd, command, error }
// `at` is when the last of those failures came back, `run` the session's ledger run id (usage-ledger.mjs
// runId), `stage` the one it had reached and `start_stage` the one it started at, `turn` its model turns
// so far, subagents' left out, `minutes` since it started, and `usd` its cost so far at list prices,
// null where a model has none.
//
// no-progress-report.mjs then compares what those sessions went on to do with similar sessions that were
// not flagged, from a matched point. A session's band is its ticket's size and its stage the one it
// started at: both are set before anything the comparison measures.
import { turnsIn } from './bench-reuse.mjs';
import { round6 } from './cache-report.mjs';
import { clipText } from './cut-text.mjs';
import { normaliseLine } from './evidence.mjs';
import { resultsIn, runsScript, shellCommands } from './log-tool-calls.mjs';
import { runFacts, runId } from './usage-ledger.mjs';
import { join } from 'node:path';

export const REPEATS = 3;
export const MIN_COMPARABLE = 10;
export const recordsPath = (state) => join(state, 'no-progress.jsonl');

const MINUTE = 60_000;
const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };

// ---- the flag --------------------------------------------------------------------------------------
// An error with what differs between two runs of one command taken out: colours, times, durations, ids
// and temporary paths. Counts stay, so "3 failed" and "2 failed" are different errors.
const sameError = (text) => normaliseLine(text
  .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
  .replace(/(?:\/private)?\/(?:tmp|var\/folders)\/[^\s'":)]+|\/\S*\/tool-results\/\S+/g, '<path>')
  .replace(/\b\d+(?:\.\d+)? ?(?:ms|s|secs?|seconds?)\b/g, '<duration>'));
const FAILED_RUN = /^Exit code [1-9]/;

// The first command a worker log shows failing with the same error REPEATS times, or null. Only the
// session's own Bash calls count, not a subagent's, and only ones that ran: a refused call did not.
//   -> { at: when the last failure came back, command, error, upTo: the log's length to that line }
export function repeatedFailure(logText) {
  if ((logText.match(/"is_error":\s*true/g) ?? []).length < REPEATS) return null;
  const calls = new Map();
  const seen = new Map();
  let upTo = 0;
  for (const line of logText.split('\n')) {
    upTo += line.length + 1;
    if (!line.includes('"tool_use"') && !line.includes('"is_error"')) continue;
    const d = parse(line);
    if (!d || d.parent_tool_use_id) continue;
    if (d.type === 'assistant') {
      for (const c of d.message?.content ?? []) if (c?.type === 'tool_use' && c.name === 'Bash') calls.set(c.id, String(c.input?.command ?? '').replace(/\s+/g, ' ').trim());
      continue;
    }
    for (const r of resultsIn(d)) {
      const command = calls.get(r.id);
      const error = r.text.trim();
      if (!command || !r.failed || !FAILED_RUN.test(error)) continue;
      calls.delete(r.id);
      const k = `${command}\0${sameError(error)}`;
      seen.set(k, (seen.get(k) ?? 0) + 1);
      if (seen.get(k) === REPEATS) return { at: d.timestamp ?? null, command, error, upTo };
    }
  }
  return null;
}

// The record of `found` (repeatedFailure's) for ticket `key` of size `size`, from its log up to then.
export function flagRecord(logText, found, { key, size, file }) {
  const before = logText.slice(0, found.upTo); // cut-ok: whole lines
  const f = runFacts(before);
  const { turns } = turnsIn(before);
  const minutes = (Date.parse(found.at ?? '') - Date.parse(f.started ?? '')) / MINUTE;
  return {
    at: found.at, ticket: key, session: f.session, run: runId(f, file), size, stage: f.stage ?? f.start_stage, start_stage: f.start_stage,
    turn: turns.filter((t) => !t.sub).length, minutes: Number.isFinite(minutes) ? Math.round(minutes * 100) / 100 : null,
    usd: turns.some((t) => t.usd == null) ? null : round6(turns.reduce((n, t) => n + t.usd, 0)),
    command: clipText(found.command, 300), error: clipText(found.error, 300),
  };
}

// ---- one ended session ----------------------------------------------------------------------------
// The heads a log shows its session pushing, subagents' pushes included, from git's own lines:
// [{ sha, branch, at }], `sha` null where git named only a new branch, and both null where a push that
// did not fail printed neither.
const isPush = (words) => (words[0] === 'git' && words[words[1] === '-C' ? 3 : 1] === 'push') || (words[0] === 'node' && runsScript(words[1], 'push-retry.mjs'));
const PUSHED = /(?:\b[0-9a-f]{7,40}\.{2,3}([0-9a-f]{7,40})|\[new branch\])\s+\S+ -> (\S+)/g;
function pushesIn(logText) {
  const calls = new Set();
  const out = [];
  for (const line of logText.split('\n')) {
    if (!line.includes('push') && !line.includes('tool_result')) continue;
    const d = parse(line);
    if (d?.type === 'assistant') {
      for (const c of d.message?.content ?? []) {
        if (c?.type === 'tool_use' && c.name === 'Bash' && shellCommands(String(c.input?.command ?? '')).some(isPush)) calls.add(c.id);
      }
      continue;
    }
    for (const r of resultsIn(d)) {
      if (!calls.delete(r.id)) continue;
      const at = Date.parse(d.timestamp);
      const heads = [...r.text.matchAll(PUSHED)].filter((m) => !m[2].startsWith('origin/')).map((m) => ({ sha: m[1] ?? null, branch: m[2], at }));
      if (heads.length) out.push(...heads);
      else if (!r.failed && !/Everything up-to-date/.test(r.text)) out.push({ sha: null, branch: null, at });
    }
  }
  return out;
}

// An ended session as the report compares it, from its whole log, or null for a log with no model turn
// or no start time. `turnAt` is when each of its own turns came; `spend` each turn's cost, or null where
// its log has a turn no recorded total covers (it was killed) or one on a model with no price.
//   -> { key, run, size, stage, start, end, turnAt, spend: [{ at, usd }] | null, pushes, repeats }
export function sessionIn(logText, { key, size, file }) {
  const f = runFacts(logText);
  const { turns } = turnsIn(logText);
  const start = Date.parse(f.started ?? '');
  if (!turns.length || !Number.isFinite(start)) return null;
  const last = logText.split('\n').findLast((l) => l.includes('"timestamp"') && parse(l)?.timestamp);
  return {
    key, run: runId(f, file), size, stage: f.start_stage ?? 'unknown', start, end: last ? Date.parse(parse(last).timestamp) : start,
    turnAt: turns.filter((t) => !t.sub).map((t) => t.at),
    spend: turns.every((t) => t.covered && t.usd != null) ? turns.map(({ at, usd }) => ({ at, usd })) : null,
    pushes: pushesIn(logText), repeats: !!repeatedFailure(logText),
  };
}

// ---- the comparison --------------------------------------------------------------------------------
// The point in an unflagged session matched to a flag: the same turn, or the same minutes in where it
// had fewer turns. `ended` where the session was over by then, so nothing it did came after the point.
function pointAt(session, flag) {
  const byTurn = session.turnAt.length >= flag.turn;
  const at = byTurn ? session.turnAt[flag.turn - 1] : session.start + flag.minutes * MINUTE;
  return { session, at, by: byTurn ? 'turn' : 'minutes', ended: at >= session.end };
}

// The flagged sessions beside the unflagged ones of their size and start stage, one row for each size
// and stage with a flag. `flags` is the records by run. A session whose log repeats a failure the pass
// never recorded is neither, and is left out.
//   -> [{ size, stage, sets: [{ session, at, points }], comparable: the unflagged sessions still
//        running at a point, few: whether they are under MIN_COMPARABLE }]
export function cohorts(sessions, flags) {
  const rows = new Map();
  for (const s of sessions) {
    const k = `${s.size}\0${s.stage}`;
    if (!rows.has(k)) rows.set(k, { size: s.size, stage: s.stage, flagged: [], unflagged: [] });
    if (flags.has(s.run)) rows.get(k).flagged.push(s);
    else if (!s.repeats) rows.get(k).unflagged.push(s);
  }
  return [...rows.values()].filter((r) => r.flagged.length).map(({ size, stage, flagged, unflagged }) => {
    const sets = flagged.map((session) => {
      const flag = flags.get(session.run);
      return { session, at: Date.parse(flag.at), points: unflagged.map((u) => pointAt(u, flag)) };
    });
    const comparable = unflagged.filter((u) => sets.some((s) => s.points.some((p) => p.session === u && !p.ended)));
    return { size, stage, sets, comparable, few: comparable.length < MIN_COMPARABLE };
  }).sort((a, b) => a.size.localeCompare(b.size) || a.stage.localeCompare(b.stage));
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const known = (xs) => xs.filter((x) => x != null);

// What a cohort's sessions did after their point. `greens` gives each run's { at: [ms], unread }: when
// each head it pushed went green before it ended, and whether any head could not be read. The unflagged
// figures are each flag's matched sessions averaged, then those averages averaged, so both sides are
// measured from the same mix of points. A flag with no unflagged session still running at its point has
// nothing to be compared with, and is left out of both.
//   -> { flagged: { n, green, reached, unread, usd, unpriced }, unflagged: { n, green, unread, usd, unpriced }, unmatched }
export function score({ sets, comparable }, greens) {
  const reached = (session, at) => {
    const g = greens.get(session.run);
    return g.at.some((x) => x > at) ? 1 : g.unread ? null : 0;
  };
  const spent = (session, at) => (session.spend ? session.spend.reduce((n, t) => n + (t.at > at ? t.usd : 0), 0) : null);
  const matched = sets.map((s) => ({ ...s, points: s.points.filter((p) => !p.ended) })).filter((s) => s.points.length);
  const green = matched.map((s) => reached(s.session, s.at));
  const usd = matched.map((s) => spent(s.session, s.at));
  const over = (read) => mean(known(matched.map((s) => mean(known(s.points.map((p) => read(p.session, p.at)))))));
  const points = matched.flatMap((s) => s.points);
  const missing = (read) => new Set(points.filter((p) => read(p.session, p.at) == null).map((p) => p.session.run)).size;
  return {
    flagged: { n: matched.length, green: mean(known(green)), reached: known(green).filter(Boolean).length, unread: green.filter((g) => g == null).length, usd: mean(known(usd)), unpriced: usd.filter((u) => u == null).length },
    unflagged: { n: comparable.length, green: over(reached), unread: missing(reached), usd: over(spent), unpriced: missing(spent) },
    unmatched: sets.length - matched.length,
  };
}
