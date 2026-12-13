#!/usr/bin/env node
// Whether worker sessions that repeat the same failure recover less often than similar ones that do not:
// the shadow no-progress records (no-progress.mjs) of this batch's last days, against its unflagged
// sessions of the same ticket size and start stage from a matched point. Only this comparison could
// justify stopping such a session; nothing here stops one, and it writes nothing.
//
//   node no-progress-report.mjs [--days <n>]     14 days without it
//
// For each size and start stage with a flagged session: the share that reached a green head after the
// point and before the session ended, and the dollars spent after it. A green head is one the session
// pushed whose checks all completed green (gate.mjs evaluateGate, on the config's required and advisory
// checks) in that time, by the times GitHub gives, judged on the workflow runs that had started by the
// session's end: marking a draft ready afterwards starts new ones on the same head. A head that cannot be
// read makes its session unknown, never a session with no green head.
//
// A session's log names a push to an existing branch by its commit; a push that made the branch names no
// commit, so that one is read from GitHub's record of the branch's creation.
import { rollupEntry, CONTEXTS } from './pr-states.mjs';
import { readQueue } from './batch-state.mjs';
import { table, usd } from './cache-report.mjs';
import * as E from './desk-env.mjs';
import { sizeOf } from './desk-q-eta.mjs';
import { evaluateGate, normaliseRollup } from './gate.mjs';
import { readLogFile } from './harvest.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { MIN_COMPARABLE, REPEATS, cohorts, recordsPath, score, sessionIn } from './no-progress.mjs';
import { gateListsOf } from './pass/shared.mjs';
import { WORKER_LOG, logRound } from './worker-cost.mjs';
import { spawnSync } from 'node:child_process';
import { readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY_MS = 24 * 60 * 60 * 1000;
const HEADS_A_QUERY = 20;
// A branch GitHub says was made within this long of the push that made it.
const CREATED_WITHIN_MS = 5 * 60 * 1000;

// ---- the sessions ----------------------------------------------------------------------------------
// This batch's ended sessions that started at or after `since`, from the logs in its state folder: one
// moved aside as a round, or the current log of a ticket that is not running.
function endedSessions(state, running, since) {
  const dir = join(state, 'logs');
  const out = { sessions: [], unreadable: 0 };
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const name of names) {
    const key = WORKER_LOG.exec(name)?.[1];
    if (!key || (logRound(name) === Infinity && running.has(key))) continue;
    const file = join(dir, name);
    try {
      if (statSync(file).mtimeMs < since) continue;
      const s = sessionIn(readLogFile(file), { key, size: sizeOf(state, key), file: basename(file) });
      if (s && s.start >= since) out.sessions.push(s);
    } catch { out.unreadable += 1; }
  }
  return out;
}

// ---- their green heads -----------------------------------------------------------------------------
function ghJson(args) {
  const r = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
  try { return JSON.parse(r.stdout); } catch { return null; }
}

// The commit branch `branch` was made at by the push at `at`, or null unread.
function createdHead(repo, branch, at) {
  const made = ghJson(['api', `repos/${repo}/activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&activity_type=branch_creation&per_page=100`]);
  const near = (Array.isArray(made) ? made : []).map((a) => ({ sha: a.after, off: Math.abs(Date.parse(a.timestamp) - at) })).filter((a) => a.off <= CREATED_WITHIN_MS);
  return near.sort((a, b) => a.off - b.off)[0]?.sha ?? null;
}

// Each commit's checks, normalised: Map sha -> [check], without any commit GitHub did not give whole.
function checksAt(repo, shas) {
  const [owner, name] = repo.split('/');
  const out = new Map();
  for (let i = 0; i < shas.length; i += HEADS_A_QUERY) {
    const page = shas.slice(i, i + HEADS_A_QUERY); // cut-ok: a list
    const fields = page.map((sha, n) => `c${n}:object(expression:"${sha}"){... on Commit{oid statusCheckRollup{all:contexts{totalCount} ${CONTEXTS}}}}`).join(' ');
    const got = ghJson(['api', 'graphql', '-f', `query=query HeadChecks($owner:String!,$name:String!){repository(owner:$owner,name:$name){${fields}}}`, '-f', `owner=${owner}`, '-f', `name=${name}`])?.data?.repository;
    page.forEach((sha, n) => {
      const c = got?.[`c${n}`];
      if (!c?.oid) return;
      const nodes = c.statusCheckRollup?.contexts?.nodes ?? [];
      if ((c.statusCheckRollup?.all?.totalCount ?? 0) <= nodes.length) out.set(sha, normaliseRollup(nodes.map(rollupEntry)));
    });
  }
  return out;
}

// When a head whose checks are `checks` went green, as they stood when its session ended at `end`, in
// ms, or null where it had not. A job its run had still to start was pending; a later attempt of one the
// run had already started had not been asked for.
function greenAt(checks, end, gate) {
  const done = (c) => Date.parse(c.completedAt ?? c.startedAt ?? '');
  const started = checks.filter((c) => Date.parse(c.startedAt ?? '') <= end);
  const pending = checks.filter((c) => c.runId && !started.includes(c) && started.some((s) => s.runId === c.runId) && !started.some((s) => s.runId === c.runId && s.name === c.name));
  const then = [...started, ...pending].map((c) => (pending.includes(c) || (c.status === 'completed' && !(done(c) <= end)) ? { ...c, status: 'in_progress', conclusion: null } : c));
  if (evaluateGate(then, gate).state !== 'pass') return null;
  return then.filter((c) => c.status === 'completed' && !gate.advisory.includes(c.name)).reduce((n, c) => Math.max(n, done(c)), 0);
}

// Each session's green heads, as score() reads them, and how many sessions pushed only heads whose every
// check was skipped (a repo that runs no CI on a draft): no green head, but no failure either.
function greenHeads(sessions, { repo, gate }) {
  const heads = new Map(sessions.map((s) => [s.run, s.pushes.map((p) => p.sha ?? (p.branch ? createdHead(repo, p.branch, p.at) : null))]));
  const checks = checksAt(repo, [...new Set([...heads.values()].flat().filter(Boolean))]);
  const greens = new Map();
  let skipped = 0;
  for (const s of sessions) {
    const mine = heads.get(s.run).map((sha) => checks.get(sha) ?? null);
    greens.set(s.run, { at: mine.filter(Boolean).map((c) => greenAt(c, s.end, gate)).filter((x) => x != null), unread: mine.includes(null) });
    const seen = mine.filter(Boolean).flat().filter((c) => Date.parse(c.startedAt ?? '') <= s.end);
    if (seen.length && seen.every((c) => c.conclusion === 'skipped')) skipped += 1;
  }
  return { greens, skipped };
}

// ---- the report ------------------------------------------------------------------------------------
const HEAD = ['size', 'start stage', 'flagged', 'unflagged', 'green after: flagged', 'green after: unflagged', '$ after: flagged', '$ after: unflagged'];
const TOO_FEW = 'too few to compare';
const pct = (x) => `${Math.round(x * 100)}%`;
const but = (n) => (n ? `, ${n} unknown` : '');
const share = (x, unread, of = '') => (x == null ? 'unknown' : `${pct(x)}${of}${but(unread)}`);
const dollars = (x, unpriced) => (x == null ? 'unknown' : `${usd(x)}${but(unpriced)}`);

function rowOf(c, greens) {
  const left = [c.size, c.stage, c.sets.length, c.comparable.length];
  if (c.few) return { cells: [...left, TOO_FEW, '', '', ''], unmatched: 0 };
  const { flagged: f, unflagged: u, unmatched } = score(c, greens);
  return { unmatched, cells: [...left, share(f.green, f.unread, ` (${f.reached} of ${f.n - f.unread})`), share(u.green, u.unread), dollars(f.usd, f.unpriced), dollars(u.usd, u.unpriced)] };
}

function report({ state, repo, running, gate, days, now = Date.now() }) {
  const since = now - days * DAY_MS;
  const { sessions, unreadable } = endedSessions(state, running, since);
  const flags = new Map(jsonlRows(recordsPath(state)).filter((r) => Date.parse(r.at) >= since && r.turn > 0).map((r) => [r.run, r]));
  const runs = new Set(sessions.map((s) => s.run));
  const rows = cohorts(sessions, flags);
  const read = new Map(rows.filter((c) => !c.few).flatMap((c) => [...c.sets.map((s) => s.session), ...c.comparable]).map((s) => [s.run, s]));
  const { greens, skipped } = greenHeads([...read.values()], { repo, gate });
  const shown = rows.map((c) => rowOf(c, greens));
  const unmatched = shown.reduce((n, r) => n + r.unmatched, 0);
  const unended = [...flags.keys()].filter((r) => !runs.has(r)).length;
  const unrecorded = sessions.filter((s) => s.repeats && !flags.has(s.run)).length;
  return [
    `NO PROGRESS (shadow): ${sessions.length} worker session(s) of ${repo} started in the last ${days} day(s) and ended, ${sessions.filter((s) => flags.has(s.run)).length} flagged for one command failing with the same error ${REPEATS} times. No session was stopped or changed.`,
    '',
    ...(shown.length ? table(HEAD, shown.map((r) => r.cells)) : ['  No flagged session to compare.']),
    '',
    `Unflagged counts the sessions of that size and start stage still running at their comparison point: the flag's turn, or its elapsed minutes where they had fewer turns. Under ${MIN_COMPARABLE} is ${TOO_FEW}.`,
    'Green after is the share that pushed a head whose checks all went green after the point and before the session ended. $ after is the mean spent after the point, at list prices. An unflagged figure is the mean over the flagged sessions\' matched sessions.',
    ...(skipped ? [`${skipped} session(s) pushed only heads whose checks were all skipped, as a draft's can be: they count as reaching no green head.`] : []),
    ...(unmatched ? [`${unmatched} flagged session(s) had no unflagged session still running at their point, so their row leaves them out of its figures.`] : []),
    ...(unended ? [`${unended} flagged session(s) are still running, started before the window or have no log here, and are left out.`] : []),
    ...(unrecorded ? [`${unrecorded} session(s) repeated a failure with no record of it, from before the pass kept one, and are left out.`] : []),
    ...(unreadable ? [`${unreadable} log(s) could not be read.`] : []),
  ].join('\n');
}

const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  const args = process.argv.slice(2);
  const days = args.length ? Number(args[1]) : 14;
  if ((args.length && (args[0] !== '--days' || args.length !== 2)) || !(days > 0)) {
    console.error('usage: no-progress-report.mjs [--days <n>]');
    process.exit(2);
  }
  try {
    const running = new Set(Object.values(readQueue(E.queueFile()).tickets ?? {}).filter((t) => t.state === 'running').map((t) => t.key));
    const gate = gateListsOf({ required: E.configValues('required-checks'), advisory: E.configValues('advisory-checks') });
    console.log(report({ state: E.stateDir(), repo: E.ghRepo(), running, gate, days }));
  } catch (e) {
    console.error(`no-progress-report: ${e.message ?? e}`);
    process.exit(1);
  }
}
