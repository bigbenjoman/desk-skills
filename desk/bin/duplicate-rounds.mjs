#!/usr/bin/env node
// How many review rounds re-read exactly what an earlier round on the same PR had read, and what they
// cost, per repo: what reusing a round could save, counted before anyone builds it.
//
//   node duplicate-rounds.mjs [--days <n>]      the last 21 days unless --days says
//
// Each round's row holds a fingerprint of its inputs (review-fingerprint.mjs, recorded by findings.mjs).
// A round is a duplicate when an earlier round of its ticket, however old, has the same hash under the
// same fingerprint version. The hash covers the PR number, so two PRs of one ticket never match, and a
// self-review run before the PR opened matches only others run before it did. A round with no fingerprint
// is unknown, never unique.
//
// A round's dollars are its share of what its session recorded: the session's last result event's cost,
// split by the tokens of each model turn at list price (bench-reuse.mjs turnsIn), summed from the start of
// the round's stage, or the findings line before it there, to its own findings line. So they take in the
// round's fixes. A round is of unknown cost, and counted apart, where its session recorded none, its log is
// gone, no turn lies in its span, or a turn ran on a model with no list price. Read-only: it reads the
// queues, the rows and the worker logs and writes nothing.
import { readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allBatches } from './batches.mjs';
import { turnsIn } from './bench-reuse.mjs';
import { table, usd } from './cache-report.mjs';
import { DAY_MS } from './day-keys.mjs';
import { baseFixKey, configuredRepos } from './desk-env.mjs';
import { parseFindings, roundKey, roundRows } from './findings.mjs';
import { markersIn, readLogFile, saidIn } from './harvest.mjs';
import { readQueueAt } from './queue-store.mjs';
import { logRound, workerLogs } from './worker-cost.mjs';

const DAYS = 21;
const ROWS = /^(.+)\.findings\.jsonl$/;

// Each review round's dollars in one worker log, by roundKey: null where they were not recorded. A stage
// marker printed again does not start the stage again, and a self-review line printed after the stage moved
// on is the Stage 4b's that ended with none, as findings.mjs reviewRounds reads both.
export function roundCosts(logText) {
  const spans = new Map(); // roundKey -> {from, at}
  let stage = null;
  let from = -Infinity;
  let opened = null; // when the Stage 4b being worked began, until a round ends in it
  let left = null; // the same of one the worker left with no round ended
  for (const line of logText.split('\n')) {
    if (!line.includes('AUTOPILOT_')) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d?.type !== 'assistant' || d.parent_tool_use_id) continue;
    const at = Date.parse(d.timestamp);
    for (const [name, value] of markersIn((d.message?.content ?? []).map(saidIn).filter((s) => s != null))) {
      if (name === 'AUTOPILOT_STAGE') {
        const next = value.trim().split(/\s+/)[0].toLowerCase();
        if (next === stage) continue;
        const is4b = /^4b\b/.test(next);
        left = is4b ? null : opened ?? left;
        opened = is4b ? at : null;
        stage = next;
        from = at;
      }
      const p = name === 'AUTOPILOT_FINDINGS' ? parseFindings(value) : null;
      if (!p?.ok || spans.has(roundKey(p.line))) continue;
      const late = p.line.reviewer === 'self' && left != null;
      spans.set(roundKey(p.line), { from: late ? left : from, at });
      if (late) left = null;
      opened = null;
      from = at;
    }
  }
  const out = new Map();
  if (!spans.size) return out;
  const { turns, recorded } = turnsIn(logText);
  const paid = turns.filter((t) => t.covered);
  const priced = recorded != null && paid.length > 0 && paid.every((t) => t.usd != null && Number.isFinite(t.at));
  const total = paid.reduce((n, t) => n + t.usd, 0);
  for (const [key, { from: start, at }] of spans) {
    const span = paid.filter((t) => t.at > start && t.at <= at);
    // A round printed after the last result event is in no recorded cost yet.
    const known = priced && total > 0 && span.length > 0 && turns.every((t) => t.covered || t.at > at);
    out.set(key, known ? (recorded * span.reduce((n, t) => n + t.usd, 0)) / total : null);
  }
  return out;
}

// `rows` (one ticket's rounds) as { ...row, at, kind }, oldest first: `at` when the round started, or where it
// recorded no start, when it was recorded, and `kind` duplicate, unique or unknown.
export function classify(rows) {
  const seen = new Set();
  return rows.map((r) => ({ ...r, at: Date.parse(r.fingerprint?.started ?? r.at) })).sort((a, b) => a.at - b.at).map((r) => {
    const f = r.fingerprint;
    if (!f?.hash) return { ...r, kind: 'unknown' };
    const id = `${f.v}:${f.hash}`;
    const kind = seen.has(id) ? 'duplicate' : 'unique';
    seen.add(id);
    return { ...r, kind };
  });
}

// One repo's rounds from `since` on (epoch ms), over its `batches` ({queue, state}, batches.mjs): each
// kind's count, the dollars of those whose cost is known, and how many are not.
export function repoRounds({ batches, since }) {
  const rows = new Map();
  const homes = new Map(); // key -> [{state, log}], `log` the key its worker's log is named by
  for (const { queue, state } of batches) {
    let names = [];
    try { names = readdirSync(join(state, 'workers')); } catch { continue; /* no worker ran in it */ }
    const q = readQueueAt(queue);
    for (const key of names.map((n) => ROWS.exec(n)?.[1]).filter(Boolean)) {
      rows.set(key, [...(rows.get(key) ?? []), ...roundRows(state, key)]);
      homes.set(key, [...(homes.get(key) ?? []), { state, log: key }]);
      // An epic PR's reviews run in its batch's base fix worker (pass.mjs recordEpicFindings).
      if (q?.epic === key && q.base) homes.get(key).push({ state, log: baseFixKey(q.base) });
    }
  }
  const out = Object.fromEntries(['duplicate', 'unique', 'unknown'].map((k) => [k, { rounds: 0, usd: 0, uncosted: 0 }]));
  for (const [key, all] of rows) {
    const mine = classify(all).filter((r) => r.at >= since);
    if (!mine.length) continue;
    const costs = new Map();
    const logs = homes.get(key).flatMap((h) => workerLogs(h.state, h.log, new Date(since).toISOString()).sort((a, b) => logRound(a) - logRound(b)));
    for (const log of logs) {
      let text;
      try { text = readLogFile(log); } catch { continue; /* its rounds' cost stays unknown */ }
      for (const [k, v] of roundCosts(text)) if (!costs.has(k)) costs.set(k, v);
    }
    for (const r of mine) {
      const cost = costs.get(roundKey(r)) ?? null;
      const o = out[r.kind];
      o.rounds += 1;
      if (cost == null) o.uncosted += 1; else o.usd += cost;
    }
  }
  return out;
}

const pct = (n, of) => (of > 0 ? `${((100 * n) / of).toFixed(1)}%` : '-');
const money = (o) => (o.rounds && o.rounds === o.uncosted ? 'unknown' : `${usd(o.usd)}${o.uncosted ? ` + ${o.uncosted} unknown` : ''}`);

// The report, for the terminal. `repos`: [{ name, rounds }], rounds as repoRounds gives them.
export function reportText({ repos, days, now }) {
  const all = ({ rounds: r }) => r.duplicate.rounds + r.unique.rounds + r.unknown.rounds;
  const ran = repos.filter(all);
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const head = `DUPLICATE REVIEW ROUNDS: the ${days} day(s) ${day(now - days * DAY_MS)} to ${day(now)}`;
  if (!ran.length) return `${head}\n  no review round recorded`;
  const rows = ran.map((x) => {
    const { duplicate: d, unique: u, unknown: k } = x.rounds;
    return [x.name, all(x), d.rounds, money(d), u.rounds, money(u), k.rounds, money(k), pct(d.usd, d.usd + u.usd)];
  });
  return [head,
    ...table(['repo', 'rounds', 'duplicate', 'duplicate $', 'unique', 'unique $', 'unknown', 'unknown $', 'duplicate share of $'], rows),
    '  duplicate: its fingerprint matches an earlier round on the same PR. unknown: recorded with no fingerprint, so neither duplicate nor unique, and left out of the share.',
    '  $ is the round\'s share of its session\'s recorded cost, its fixes included; "+ n unknown" is n round(s) whose cost was not recorded, left out of the $ and the share.',
  ].join('\n');
}

const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  const args = process.argv.slice(2);
  const days = args.length ? Number(args[1]) : DAYS;
  if ((args.length && (args[0] !== '--days' || args.length !== 2)) || !(days > 0)) {
    console.error('usage: duplicate-rounds.mjs [--days <n>]');
    process.exit(2);
  }
  const now = Date.now();
  const repos = configuredRepos().map((r) => ({ name: r.ghRepo, rounds: repoRounds({ batches: allBatches(r.slug), since: now - days * DAY_MS }) }));
  console.log(reportText({ repos, days, now }));
}
