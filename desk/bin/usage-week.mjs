// The weekly spend check (`usage-ledger.mjs reconcile --week`): seven UTC days of usage ledger dollars
// against the same sessions repriced from their transcripts, per repo, provider and caller, over every
// repo. Its report goes to the terminal only.
//
// A ledger line's dollars are its run's and its preflights'. A transcript request is priced at its own
// model's list prices (cache-report.mjs requestUsd, subscription-use.mjs codexSessions). A run counts on
// the day it ended, its requests with it, since its line holds one total; a request no line covers
// counts on its own day, under the caller its transcript shows. A Claude run is joined to its
// transcript by session id. Its preflights are sessions of their own that no line names, one before each
// start (spawn-worker.sh), so each is joined to its run by the ticket's worktree and the time. A Codex
// run's line holds desk's session id, which no Codex log names, so its turns are joined the same way.
//
// The week fails its coverage check on any gap, so a figure is never read off a week desk saw part of:
// a day's ledger sessions with no transcript left, a provider or caller on one side only, a session with
// no dollars in the ledger, a request on a model with no price, or a week with nothing on either side.
// `coverage.days` keeps each day's result.
import { basename } from 'node:path';
import { requestUsd, table, usd } from './cache-report.mjs';
import { liveEndpointDirs } from './endpoint-runs.mjs';
import { claudeRequests, claudeUseDirs, codexSessions, codexUseDirs, repoOfCwd, repoPlaces, workerDirs } from './subscription-use.mjs';
import { tokenTotal } from './worker-cost.mjs';

const DAY_MS = 86_400_000;
// How long before its run's start a preflight may have run: a few calls, each ended at five minutes.
const PREFLIGHT_MS = 30 * 60_000;
const MAX_GAP = 0.05;
const SHOWN_SESSIONS = 10;
const NO_REPO = '(no configured repo)';
// What a Codex session no ledger line covers is counted under: its log names no caller.
const CODEX_UNKNOWN = 'codex, caller unknown';
// The providers whose transcripts are kept on this computer. A cloud session's stay in its container,
// and an endpoint's folder (OpenCode Go's) is read only while its worker runs (claude-logins.mjs).
const KEPT = new Set(['claude', 'codex']);

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10); // cut-ok: an ISO date
const add = (map, key, make) => { if (!map.has(key)) map.set(key, make()); return map.get(key); };

// The seven UTC days ending on `last`, yesterday without one.  -> { from, to, days } (`to` exclusive), or
// null where `last` is no day
export function weekTo(last = dayOf(Date.now() - DAY_MS)) {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(last) ? Date.parse(`${last}T00:00:00Z`) : NaN;
  if (!Number.isFinite(at) || dayOf(at) !== last) return null;
  const from = at - 6 * DAY_MS;
  return { from, to: at + DAY_MS, days: Array.from({ length: 7 }, (_, i) => dayOf(from + i * DAY_MS)) };
}

// A ledger line as a run: its provider, when it ran, and its dollars, null where none were recorded.
export function runOf(l) {
  const provider = l.location === 'cloud' ? `${l.runner} (cloud)` : l.runner;
  // A failed Codex build closes with a result event that carries no cost, which reads as 0.
  const unread = l.usd == null || (provider === 'codex' && l.usd === 0);
  return { l, provider, start: Date.parse(l.started_at ?? ''), end: Date.parse(l.ended_at ?? l.at), usd: unread ? null : l.usd + (l.preflight_usd ?? 0) };
}
const within = (week, ms) => ms >= week.from && ms < week.to;

// The span of transcripts the week's runs need: back to the preflight of the earliest that ended in it.
export function readWindow(lines, week) {
  const starts = lines.map(runOf).filter((r) => within(week, r.end) && Number.isFinite(r.start)).map((r) => r.start - PREFLIGHT_MS);
  return { from: starts.reduce((a, b) => Math.min(a, b), week.from), to: week.to };
}

// Every priced request in the span, from each Claude login's transcripts and each Codex login's logs.
//   -> [{ provider, session, cwd, repo, caller, at, model, usd (null with no price), write }], `write` its
//      cache writes' dollars, `caller` null where only a subagent's transcript of the session is left
export function readSpend(span, { places = repoPlaces(), worktrees = workerDirs(), claudeDirs = claudeUseDirs(), codexDirs = codexUseDirs() } = {}) {
  const live = new Set(liveEndpointDirs());
  const reqs = claudeRequests(claudeDirs.filter((d) => !live.has(d.dir)), span, worktrees);
  const callers = new Map();
  for (const q of reqs) if (q.caller) callers.set(q.session, q.caller);
  const out = reqs.map(({ cwd, r, session }) => {
    const price = requestUsd(r);
    return { provider: 'claude', session, cwd, repo: repoOfCwd(cwd, places), caller: callers.get(session) ?? null, at: r.at, model: r.model, usd: price?.total ?? null, write: price?.write ?? 0 };
  });
  for (const { session, cwd, turns } of codexSessions(codexDirs, span)) {
    for (const x of turns) out.push({ provider: 'codex', session, cwd, repo: repoOfCwd(cwd, places), caller: CODEX_UNKNOWN, at: x.at, model: x.model, usd: x.usd, write: 0 });
  }
  return out;
}

// `runs` by what finds a request's run: a Claude worker's own session, else its provider, repo and
// ticket, where it was sent while that run was open, or as a Claude run's preflight shortly before.
function finder(runs) {
  const bySession = new Map();
  const byTicket = new Map();
  for (const r of [...runs].sort((a, b) => a.end - b.end)) {
    if (r.provider === 'claude') add(bySession, r.l.session, () => []).push(r);
    add(byTicket, `${r.provider}\0${r.l.repo}\0${r.l.ticket}`, () => []).push(r);
  }
  return (q) => {
    const own = q.provider === 'claude' ? bySession.get(q.session) : null;
    if (own) return own.find((r) => q.at <= r.end) ?? null;
    if (q.provider === 'claude' && q.caller !== 'worker') return null;
    const lead = q.provider === 'claude' ? PREFLIGHT_MS : 0;
    return byTicket.get(`${q.provider}\0${q.repo}\0${basename(q.cwd)}`)?.find((r) => q.at >= r.start - lead && q.at <= r.end) ?? null;
  };
}

const gapOf = (g) => { const top = Math.max(g.ledger, g.transcript); return top ? (g.ledger - g.transcript) / top : 0; };

// The week's check of ledger `lines` (readLines') against `spend` (readSpend's).
//   -> { ok, week, groups: { repo, provider, caller: Map name -> { ledger, transcript } }, over: [{ repo, gap,
//        sessions, more }], coverage: { ok, days: [day row], problems: [line] }, byDay: Map day -> Map repo ->
//        dollars, unattributed: Map repo -> the transcript dollars no ticket's ledger line covers, writes, total }
export function weekReport({ lines, spend, week }) {
  const all = lines.map(runOf).filter((r) => Number.isFinite(r.end));
  const runs = all.filter((r) => within(week, r.end));
  const find = finder(all);
  const groups = { repo: new Map(), provider: new Map(), caller: new Map() };
  const sessions = new Map();
  const days = new Map(week.days.map((d) => [d, { day: d, sessions: new Set(), missing: new Set(), noDollars: new Set(), unpriced: new Map(), requests: 0,
    ledger: { provider: new Set(), caller: new Set() }, transcript: { provider: new Set(), caller: new Set() } }]));
  const byDay = new Map(week.days.map((d) => [d, new Map()]));
  const count = (side, o, dollars) => {
    for (const k of ['repo', 'provider', 'caller']) add(groups[k], o[k], () => ({ ledger: 0, transcript: 0 }))[side] += dollars ?? 0;
    const s = add(sessions, `${o.repo}\0${o.session}`, () => ({ ...o, ledger: 0, transcript: 0, unread: false }));
    s[side] += dollars ?? 0;
    if (side === 'ledger' && dollars == null) s.unread = true;
    for (const k of ['provider', 'caller']) days.get(o.day)[side][k].add(o[k]);
  };

  const kept = new Set(); // the Claude sessions with a transcript, and the Codex runs with a log
  const unattributed = new Map();
  let writes = 0, total = 0;
  for (const q of spend) {
    const run = find(q);
    if (q.provider === 'codex') { if (run) kept.add(run); } else if (q.caller) kept.add(q.session);
    const at = run?.end ?? q.at;
    if (!within(week, at)) continue;
    const day = dayOf(at);
    const repo = run?.l.repo ?? q.repo ?? NO_REPO;
    count('transcript', { repo, provider: q.provider, caller: run?.l.caller ?? q.caller ?? 'other', session: run?.l.session ?? q.session, ticket: run?.l.ticket ?? null, day }, q.usd);
    const d = days.get(day);
    d.requests += 1;
    if (q.usd == null) { const m = q.model ?? 'unnamed'; d.unpriced.set(m, (d.unpriced.get(m) ?? 0) + 1); continue; }
    byDay.get(day).set(repo, (byDay.get(day).get(repo) ?? 0) + q.usd);
    if (!run?.l.ticket) unattributed.set(repo, (unattributed.get(repo) ?? 0) + q.usd);
    writes += q.write;
    total += q.usd;
  }
  for (const r of runs) {
    const day = dayOf(r.end);
    count('ledger', { repo: r.l.repo, provider: r.provider, caller: r.l.caller, session: r.l.session, ticket: r.l.ticket, day }, r.usd);
    // A provider with no transcripts kept is named as one, not as pruned days.
    if (!KEPT.has(r.provider)) continue;
    const d = days.get(day);
    if (r.usd == null) d.noDollars.add(r.l.session);
    // A session that sent nothing has no request to find.
    if (r.l.tokens && tokenTotal(r.l.tokens) === 0 && r.usd != null) continue;
    d.sessions.add(r.l.session);
    if (!kept.has(r.provider === 'codex' ? r : r.l.session)) d.missing.add(r.l.session);
  }

  const coverage = coverageOf([...days.values()]);
  const over = [...groups.repo].map(([repo, g]) => ({ repo, gap: gapOf(g) })).filter((x) => Math.abs(x.gap) > MAX_GAP).map((x) => {
    const rows = [...sessions.values()].filter((s) => s.repo === x.repo && s.ledger !== s.transcript).sort((a, b) => Math.abs(b.ledger - b.transcript) - Math.abs(a.ledger - a.transcript));
    return { ...x, sessions: rows.slice(0, SHOWN_SESSIONS), more: Math.max(0, rows.length - SHOWN_SESSIONS) }; // cut-ok: a list
  });
  return { ok: coverage.ok && !over.length, week, groups, over, coverage, byDay, unattributed, writes, total };
}

// Each day's coverage and the week's problems. A name on the ledger side only is one with no transcript
// all week: on one day alone it is that day's pruned sessions. One on the transcript side only is
// judged by day, so a caller the ledger starts recording mid-week still leaves its earlier days failed.
function coverageOf(days) {
  const problems = [];
  const n = (x, one) => `${x} ${one}${x === 1 ? '' : 's'}`;
  const oneSided = new Map();
  const rows = days.map((d) => {
    const names = (side) => ['provider', 'caller'].flatMap((k) => [...d[side][k]].map((v) => [k, v]));
    const ledgerOnly = names('ledger').filter(([k, v]) => !days.some((x) => x.transcript[k].has(v))).map(([k, v]) => `${k} ${v}`);
    const transcriptOnly = names('transcript').filter(([k, v]) => !d.ledger[k].has(v)).map(([k, v]) => `${k} ${v}`);
    for (const x of ledgerOnly) add(oneSided, `${x}: in the ledger with no transcript`, () => []).push(d.day);
    for (const x of transcriptOnly) add(oneSided, `${x}: in the transcripts with no ledger line`, () => []).push(d.day);
    const pruned = !d.missing.size ? null : d.requests ? 'partial' : 'all';
    if (pruned === 'all') problems.push(`${d.day}: transcripts pruned entirely, none left for its ${n(d.sessions.size, 'ledger session')}`);
    if (pruned === 'partial') problems.push(`${d.day}: transcripts partially pruned, ${d.missing.size} of ${n(d.sessions.size, 'ledger session')} with none left`);
    if (d.noDollars.size) problems.push(`${d.day}: ${n(d.noDollars.size, 'ledger session')} with no dollars recorded`);
    for (const [m, c] of d.unpriced) problems.push(`${d.day}: ${n(c, 'request')} on ${m}, a model with no price`);
    return { day: d.day, ok: !pruned && !d.noDollars.size && !d.unpriced.size && !ledgerOnly.length && !transcriptOnly.length, pruned, transcriptOnly };
  });
  for (const [what, on] of oneSided) problems.push(`${what} (${on.join(', ')})`);
  if (days.every((d) => !d.requests && !d.ledger.provider.size)) problems.push('no ledger line and no transcript in the week');
  return { ok: !problems.length, days: rows, problems };
}

const pct = (x) => `${(100 * x).toFixed(1)}%`;

export function weekText(r) {
  const { week, coverage } = r;
  const out = [`USAGE WEEK ${week.days[0]}..${week.days.at(-1)} (UTC): ledger dollars against transcripts repriced at list prices, each run on the day it ended; the gap is ledger less transcripts, over the larger`,
    ...table(['', '', 'ledger $', 'transcript $', 'gap'], ['repo', 'provider', 'caller'].flatMap((k) => [...r.groups[k]].sort(([a], [b]) => a.localeCompare(b))
      .map(([name, g], i) => [i ? '' : k, name, usd(g.ledger), usd(g.transcript), pct(gapOf(g))])))];
  for (const o of r.over) {
    out.push(`GAP ${o.repo} is ${pct(Math.abs(o.gap))} apart, over ${MAX_GAP * 100}%; its sessions furthest apart:`,
      ...table(['session', 'ticket', 'provider', 'caller', 'ledger $', 'transcript $', 'apart'], o.sessions.map((s) => [s.session, s.ticket ?? '-', s.provider, s.caller, s.unread ? 'unread' : usd(s.ledger), usd(s.transcript), usd(Math.abs(s.ledger - s.transcript))])),
      ...(o.more ? [`  (${o.more} more)`] : []));
  }
  if (!coverage.ok) return [...out, `COVERAGE FAIL: ${coverage.days.filter((d) => !d.ok).length} of 7 days with a gap, so no dollars per day are given`, ...coverage.problems.map((p) => `  ${p}`)].join('\n');
  const repos = [...r.groups.repo.keys()].sort();
  return [...out, 'COVERAGE OK: every ledger session has its transcript, and every provider and caller is on both sides',
    ...table(['transcript $ per day', ...repos, 'total'], [...r.byDay].map(([day, m]) => [day, ...repos.map((x) => usd(m.get(x) ?? 0)), usd([...m.values()].reduce((a, b) => a + b, 0))])),
    `cache writes are ${pct(r.total ? r.writes / r.total : 0)} of the dollars (${usd(r.writes)} of ${usd(r.total)})`].join('\n');
}
