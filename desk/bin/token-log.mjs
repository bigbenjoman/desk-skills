#!/usr/bin/env node
// The token log: costs/tokens.jsonl beside the cost cache, one line appended each time a worker's
// session ends, with what that round cost by worker-cost.mjs's own readers, so the ticket's Cost tab,
// Usage & costs, worker-cost.mjs and phase0-report.mjs all read the same figures. Append-only: a
// session resumed into the same log writes its line again with the log's figures so far, and readers
// keep the last line per session. A round whose log has no result event is written as unknown (null
// tokens and cost), never zero. Runs that finished before the log began are not in it.
//
//   node token-log.mjs record --state <dir> --ticket <KEY> --session <id> --log <worker log> [--repo <slug>] [--caller worker]
//       appends the line for that session, from its log as it stands; prints nothing, exits 0 even
//       when it cannot write, as a record never stops a worker's exit
//
// A line: { v, at, repo, batch, ticket, session, round, caller, model, tokens: { cache_read, cache_write,
// input, output } | null, usd | null, preflight_usd, ms | null }. `input` is fresh input only;
// worker-cost's input column is input plus both cache kinds. `usd` is the session's total_cost_usd
// (notional on a subscription), `preflight_usd` the permissions preflights logged before it, which
// worker-cost adds to its cost column. A Codex round's `usd` is its usage event's (worker-cost.mjs
// codexUsage), null where the event knows none; the event's tokens are not read.
//
// A session whose exit wrapper never wrote its line (its release pruned while it ran, the machine
// stopped) is still in its worker log: readers given the repo's batch state folders add it from there
// (unrecorded), as phase0-report counts it.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { costDir } from './cost-cache.mjs';
import { readLogFile } from './harvest.mjs';
import { markedLines } from './marked-lines.mjs';
import { codexUsage, logUsage, logTokens, logTokenUse, modelFamily, preflightOnly, preflightUsage, WORKER_LOG } from './worker-cost.mjs';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const tokenLogPath = (dir = costDir()) => join(dir, 'tokens.jsonl');

// The batch a state directory is (`…/batches/<name>`), or null for a repo's standing state.
export const batchOf = (state) => (state && basename(dirname(state)) === 'batches' ? basename(state) : null);

// The model a log's session ran on: its last init event's, else the model that did the most output.
function modelOf(text) {
  let init = null;
  let result = null;
  for (const line of text.split('\n')) {
    if (!line.includes('"init"') && !line.includes('"result"')) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d?.type === 'system' && d.subtype === 'init' && d.model) init = d.model;
    if (d?.type === 'result') result = d;
  }
  if (init) return init;
  const top = Object.entries(result?.modelUsage ?? {}).sort((a, b) => (Number(b[1]?.outputTokens) || 0) - (Number(a[1]?.outputTokens) || 0))[0];
  return top?.[0] ?? null;
}

// The round a ticket's current log is: one more than the rounds moved aside beside it
// (`<KEY>.log.round<n>`, gzipped or not), as worker-cost.mjs orders a ticket's logs; null for a log
// not named as a current one.
export function logRoundOf(log) {
  const m = basename(log).match(WORKER_LOG);
  if (!m || m[2]) return null;
  let names = [];
  try { names = readdirSync(dirname(log)); } catch { return 1; }
  return names.filter((n) => { const k = n.match(WORKER_LOG); return k && k[1] === m[1] && k[2]; }).length + 1;
}

// One round's line from its log's text, or null for a log holding only preflights (no worker ran),
// as worker-cost.mjs skips one; an empty or unreadable log is an unknown round, as it counts one.
// `models` is its tokens by model id, subagents' included, where the log says.
export function roundLine({ text, repo, batch = null, ticket, session, round = null, caller = 'worker', at = new Date() }) {
  if (preflightUsage(text).n && preflightOnly(text)) return null;
  const u = logUsage(text);
  const t = u && logTokens(text);
  // A Codex run's dollars are its usage event's, as phase0-report's ticket rows count them; the event's
  // tokens and models are not read here.
  const codex = codexUsage(text);
  const byModel = t && !codex && logTokenUse(text)?.models;
  return {
    v: 1, at: at.toISOString(), repo, batch, ticket, session, round, caller, model: modelOf(text),
    tokens: t ? { cache_read: t.cacheRead, cache_write: t.cacheWrite, input: t.uncached, output: t.output } : null,
    ...(byModel && Object.keys(byModel).length ? { models: byModel } : {}),
    usd: (codex ? codex.usd : u?.cost) ?? null, preflight_usd: preflightUsage(text).cost, ms: u ? u.ms : null,
  };
}

// Appends the line for one session's log to the token log: the line written, or null for none.
export function record({ log, repo, batch = null, ticket, session, caller = 'worker', path = tokenLogPath(), now = new Date() }) {
  let text = '';
  try { text = readLogFile(log); } catch { /* unreadable: an unknown round */ }
  const line = roundLine({ text, repo, batch, ticket, session, round: logRoundOf(log), caller, at: now });
  if (!line) return null;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(line)}\n`);
  return line;
}

export const sessionKey = (r) => `${r.repo}\u0000${r.ticket}\u0000${r.session}`;

// Every round in the token log, oldest first: the last line written for each session, in the place
// of its first, whichever batch each line names: a session resumed after its batch moved records its
// usage so far again under the new one. A line that cannot be read is skipped.
export function readTokenLog(path = tokenLogPath()) {
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch { return []; }
  const rounds = new Map();
  for (const l of text.split('\n')) {
    let d;
    try { d = JSON.parse(l); } catch { continue; }
    if (!d?.repo || !d.ticket || !d.session || !Number.isFinite(Date.parse(d.at))) continue;
    rounds.set(sessionKey(d), d);
  }
  return [...rounds.values()];
}

// What one worker log was read as, kept while its size and time stay the same: `session`, the session
// it ran (its last start's desk_spawn line, else its last result event's, else null), `line`, its
// round once read for `repo` (null for only preflights), and `refused`, the cost of one holding only
// preflights once read for it (null for any other).
const readLogs = new Map();
function logRead(path, st) {
  const seen = readLogs.get(path);
  if (seen && seen.size === st.size && seen.mtimeMs === st.mtimeMs) return seen;
  const last = (mark, field) => {
    let found = null;
    for (const l of markedLines(path, mark)) {
      try { const d = JSON.parse(l); if (typeof d?.[field] === 'string' && d[field]) found = d[field]; } catch { /* a cut line */ }
    }
    return found;
  };
  let session;
  // A log that cannot be read now (moved aside as it was opened, a gzip cut short) names no session,
  // and is read again the next time.
  try { session = last('"desk_spawn"', 'session') ?? last('"type":"result"', 'session_id'); } catch { return { session: null }; }
  const read = { size: st.size, mtimeMs: st.mtimeMs, session, line: undefined };
  readLogs.set(path, read);
  return read;
}

// Whether reading `a` of a session shows more spent than `b`: a result where `b` has none, or, both
// with one or both without, a larger cost, its preflights' included.
const spent = (r) => (Number(r.usd) || 0) + (Number(r.preflight_usd) || 0);
const spentMore = (a, b) => (a.tokens && !b.tokens) || (Boolean(a.tokens) === Boolean(b.tokens) && spent(a) > spent(b));

// The rounds repo `repo`'s worker logs in `states` (its batches' state folders) hold that `rounds` lack,
// each log last written in [since, until), for one `ticket` or all: the line its exit would have
// written, at that last write. A session still running reads as it stands, until its own line replaces
// it; a log holding only preflights, or naming no session, is left out. A session `rounds` holds whose
// log was written after its line (a resume whose exit recorded nothing) is read again too, and kept
// where the log shows more spent than the line. `onPreflights` is given each log holding only preflights,
// as { ticket, at (epoch ms), usd }: no round has their cost.
export function unrecorded(rounds, { repo, states = [], since = -Infinity, until = Infinity, ticket = null, onSession = null, onPreflights = null }) {
  const have = new Map(rounds.filter((r) => r.repo === repo).map((r) => [sessionKey(r), r]));
  const out = new Map();
  for (const state of new Set(states)) {
    let names = [];
    try { names = readdirSync(join(state, 'logs')); } catch { continue; }
    for (const name of names) {
      const m = name.match(WORKER_LOG);
      if (!m || (ticket && m[1] !== ticket)) continue;
      const path = join(state, 'logs', name);
      let st;
      try { st = statSync(path); } catch { continue; }
      // A recorded session still has provenance, even when its line needs no refresh.
      if (onSession && st.size) {
        const { session } = logRead(path, st);
        if (session) onSession({ repo, ticket: m[1], session });
      }
      if (!(st.mtimeMs >= since && st.mtimeMs < until) || !st.size) continue;
      const read = logRead(path, st);
      const { session } = read;
      if (!session && onPreflights) {
        if (read.refused === undefined) {
          let text = null;
          try { text = readLogFile(path); } catch { /* unreadable: no cost to give */ }
          read.refused = text != null && preflightOnly(text) ? preflightUsage(text).cost : null;
        }
        if (read.refused != null) onPreflights({ ticket: m[1], at: st.mtimeMs, usd: read.refused });
      }
      const key = sessionKey({ repo, ticket: m[1], session });
      const got = have.get(key);
      if (!session || (got && Date.parse(got.at) >= st.mtimeMs)) continue;
      if (read.line === undefined || read.repo !== repo) {
        let text = '';
        try { text = readLogFile(path); } catch { /* unreadable: an unknown round */ }
        read.repo = repo;
        read.line = roundLine({ text, repo, batch: batchOf(state), ticket: m[1], session, round: m[2] ? Number(m[2]) : logRoundOf(path), at: new Date(st.mtimeMs) });
      }
      // Only preflights: the spawn after them was refused, so no session ran.
      if (!read.line) continue;
      if (got && !spentMore(read.line, got)) continue;
      have.set(key, read.line);
      out.set(key, read.line);
    }
  }
  return [...out.values()];
}

// `rounds` with what each of `repos`' worker logs add (unrecorded), a session read again from its log
// in place of its line, oldest first; `statesOf(slug)` gives a repo's batch state folders.
export function withUnrecorded(rounds, { repos, statesOf, since, until, ticket = null, onSession = null, onPreflights = null }) {
  const extra = repos.flatMap((slug) => unrecorded(rounds, { repo: slug, states: statesOf(slug), since, until, ticket, onSession, onPreflights }));
  if (!extra.length) return rounds;
  const again = new Set(extra.map(sessionKey));
  return [...rounds.filter((r) => !again.has(sessionKey(r))), ...extra].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const KINDS = ['cache_read', 'cache_write', 'input', 'output'];
const noTokens = () => ({ cache_read: 0, cache_write: 0, input: 0, output: 0 });
export const tokenSum = (t) => KINDS.reduce((n, k) => n + (Number(t?.[k]) || 0), 0);
// Cache reads over every input token, or null with no input.
export const cacheHit = (t) => { const i = t.cache_read + t.cache_write + t.input; return i ? t.cache_read / i : null; };
// A round's notional: its session's cost plus its preflights, as worker-cost's cost column has it.
export const notional = (r) => (r.usd == null ? null : r.usd + (Number(r.preflight_usd) || 0));

// The known rounds added up, how many were unknown, and how many others have no known dollars (a Codex
// run on a model with no price): { tokens, total, usd, ms, rounds, unknown, usd_only, unpriced }. `usd` has
// every dollar known, as phase0-report's spend does: an unknown round's preflights, and what a Codex run
// that left a patch cost, `usd_only` counting those of the unknown rounds.
export function totalOf(rounds) {
  const out = { tokens: noTokens(), total: 0, usd: 0, ms: 0, rounds: rounds.length, unknown: 0, usd_only: 0, unpriced: 0 };
  for (const r of rounds) {
    out.usd += notional(r) ?? (Number(r.preflight_usd) || 0);
    if (!r.tokens) { out.unknown += 1; if (r.usd != null) out.usd_only += 1; continue; }
    if (r.usd == null) out.unpriced += 1;
    for (const k of KINDS) out.tokens[k] += Number(r.tokens[k]) || 0;
    out.ms += Number(r.ms) || 0;
  }
  out.total = tokenSum(out.tokens);
  return out;
}

// The rounds' total with the cost of the logs holding only preflights (unrecorded `onPreflights`) in its
// `usd`, and apart as `preflights`: no worker ran in them, so they are no round.
export function totalWithPreflights(rounds, refused) {
  const t = totalOf(rounds);
  const preflights = refused.reduce((n, p) => n + p.usd, 0);
  return { ...t, usd: t.usd + preflights, preflights };
}

// The rounds of one repo (every repo with none) recorded in [since, until) (epoch ms).
export const inWindow = (rounds, { repo = null, since = -Infinity, until = Infinity } = {}) =>
  rounds.filter((r) => (!repo || r.repo === repo) && Date.parse(r.at) >= since && Date.parse(r.at) < until);

// One ticket's rounds, each with the round its line recorded (else its place in the order they ran),
// and their total.
export function ticketRounds(rounds, { repo, ticket }) {
  const mine = rounds.filter((r) => r.repo === repo && r.ticket === ticket);
  return {
    rounds: mine.map((r, i) => ({ round: Number.isInteger(r.round) ? r.round : i + 1, batch: r.batch, session: r.session, caller: r.caller, model: r.model, at: r.at,
      tokens: r.tokens, total: r.tokens ? tokenSum(r.tokens) : null, hit: r.tokens ? cacheHit(r.tokens) : null, usd: notional(r), ms: r.ms })),
    total: totalOf(mine),
  };
}

// A round's model as Usage & costs groups them (opus, sonnet, haiku), or `other` for one with none.
export const modelGroup = (model) => modelFamily(model) ?? 'other';

// Each local day from the one `since` falls in to the one `now` does, with its tokens by kind and by
// model group (each model's own where the round's line has `models`, else all under its one model),
// cache hit and rounds. A window of whole 24-hour days from a time of day spans one day more than it
// has days, its first and last only in part.
export function byDay(rounds, { since, now = Date.now() }) {
  const out = [];
  const d = new Date(since);
  d.setHours(12, 0, 0, 0);
  for (const last = E.localDay(now); out.length < 400; d.setDate(d.getDate() + 1)) {
    out.push({ day: E.localDay(d.getTime()), tokens: noTokens(), models: {}, rounds: 0, unknown: 0 });
    if (out.at(-1).day === last) break;
  }
  const at = new Map(out.map((d) => [d.day, d]));
  for (const r of rounds) {
    const d = at.get(E.localDay(Date.parse(r.at)));
    if (!d) continue;
    d.rounds += 1;
    if (!r.tokens) { d.unknown += 1; continue; }
    for (const k of KINDS) d.tokens[k] += Number(r.tokens[k]) || 0;
    const split = r.models && typeof r.models === 'object' ? Object.entries(r.models) : [];
    for (const [model, n] of split.length ? split : [[r.model, tokenSum(r.tokens)]]) {
      const m = modelGroup(model);
      d.models[m] = (d.models[m] ?? 0) + (Number(n) || 0);
    }
  }
  return out.map((d) => ({ ...d, total: tokenSum(d.tokens), hit: cacheHit(d.tokens) }));
}

// Tickets by tokens, highest first, each with its notional and rounds; a ticket with an unknown round
// has no tokens or notional (unknown, never a part sum) and comes after those that do; one with an
// unpriced round has no notional.
export function topTickets(rounds, { limit = 10 } = {}) {
  const by = new Map();
  for (const r of rounds) {
    const k = `${r.repo}\u0000${r.ticket}`;
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  return [...by.values()].map((rs) => {
    const t = totalOf(rs);
    return { repo: rs[0].repo, ticket: rs[0].ticket, rounds: rs.length, unknown: t.unknown, total: t.unknown ? null : t.total, usd: t.unknown || t.unpriced ? null : t.usd };
  }).sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || a.ticket.localeCompare(b.ticket)).slice(0, limit); // cut-ok: a list
}

// What Usage & costs draws for the `days` 24-hour days to `now`, the window phase0-report --days
// reads, for one repo or every one: the window's total, its tokens by local day (which add up to the
// total), its top tickets, and `empty` while it has no round at all. `statesOf(slug)` gives a repo's
// batch state folders, whose worker logs fill in the rounds the token log lacks (unrecorded) and, in the
// window's total, the preflights that started no worker; with
// none, the token log alone. With no `repo`, the logs read are those of every repo the token log
// names and of `repos`, so a repo it has no line for is counted too.
export function tokensView({ rounds = readTokenLog(), repo = null, days = 14, now = Date.now(), statesOf = null, repos = [] } = {}) {
  const since = now - days * DAY_MS;
  const until = now + 1;
  const slugs = repo ? [repo] : [...new Set([...rounds.map((r) => r.repo), ...repos])];
  const refused = [];
  const all = statesOf ? withUnrecorded(rounds, { repos: slugs, statesOf, since, until, onPreflights: (p) => refused.push(p) }) : rounds;
  const shown = inWindow(all, { repo, since, until });
  return {
    empty: all.length === 0, repo, days, since: new Date(since).toISOString(), until: new Date(now).toISOString(),
    total: totalWithPreflights(shown, refused), by_day: byDay(shown, { since, now }), top: topTickets(shown),
  };
}

// ---- CLI -----------------------------------------------------------------------------------------
const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
const usage = () => {
  console.error('usage: token-log.mjs record --state <dir> --ticket <KEY> --session <id> --log <worker log> [--repo <slug>] [--caller worker]');
  process.exit(2);
};
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  record(args) {
    const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
    if (!opt('--state') || !opt('--ticket') || !opt('--session') || !opt('--log')) usage();
    try {
      const repo = opt('--repo') ?? E.repoSlug();
      record({ log: opt('--log'), repo, batch: batchOf(opt('--state')), ticket: opt('--ticket'), session: opt('--session'), caller: opt('--caller') ?? 'worker' });
    } catch (e) {
      console.error(`token-log: ${e.message}`);
    }
  },
};
if (isMain()) {
  const [cmd, ...args] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(args);
}
