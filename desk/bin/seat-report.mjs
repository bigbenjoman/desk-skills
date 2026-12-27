#!/usr/bin/env node
// What each desk-review finder seat reads and finds, from the review rounds the pass recorded
// (findings.mjs: each ticket's findings file and its repeated rounds), so trimming a seat's input can be
// judged on evidence.
//
//   node seat-report.mjs [--days <n>] [--replay <finder-eval --out dir | its results.json>] [--state <dir>]
//
// Per seat, over the rounds of the last --days (14): how many reviews it ran in, its input and output
// tokens per review (over the rounds whose tokens were read), its cache writes, cache reads and tool calls
// (over the rounds that recorded them, `not recorded` with none: a codex seat, an older round), the share of its reviews with a finding that
// survived refutation, and the share of the files it read that lie outside the changed files Phase 2
// routed to it. A seat in fewer than MIN_REVIEWS reviews is too few to estimate: its shares are not
// printed. With --replay, a saved finder-eval run (the DS-1455 replay set), each seat's recall of the
// set's known P0 and P1 findings is printed beside its token figure, one per model the run named.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import { roundRows } from './findings.mjs';
import { seatScore } from './finder-eval.mjs';
import { REVIEW_ROLES } from './worker-agents.mjs';

export const MIN_REVIEWS = 20;
export const DEFAULT_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const FINDINGS_FILE = /^(.+)\.findings\.jsonl$/;

// Every recorded round in `state`.
export function stateRounds(state) {
  let names = [];
  try { names = readdirSync(join(state, 'workers')); } catch { return []; }
  return names.flatMap((n) => {
    const key = FINDINGS_FILE.exec(n)?.[1];
    return key ? roundRows(state, key) : [];
  });
}

// Every recorded round in `state` from the last `days` that lists its finder seats.
export function seatRounds(state, days = DEFAULT_DAYS, now = Date.now()) {
  const since = now - days * DAY_MS;
  return stateRounds(state).filter((l) => Array.isArray(l.seats) && Date.parse(l.at) >= since && Date.parse(l.at) <= now);
}

// Each seat's figures over `rounds`.
//   -> [{ role, reviews, tokened, input, output, cached, cache_write, cache_read, tool_calls, found, outside }]
// input and output are per review over the `tokened` rounds whose tokens were read, and the cache figures and
// tool calls over the `cached` rounds that recorded them, null with none; found and outside are shares, null
// where nothing was recorded or the seat ran in too few reviews.
const CACHE_FIGURES = ['cache_write', 'cache_read', 'tool_calls'];
export function seatFigures(rounds) {
  const by = new Map();
  for (const l of rounds) for (const s of l.seats) {
    const a = by.get(s.role) ?? { role: s.role, reviews: 0, tokened: 0, input: 0, output: 0, cached: 0, cache_write: 0, cache_read: 0, tool_calls: 0, found: 0, read: 0, outside: 0, measured: 0 };
    a.reviews++;
    if (CACHE_FIGURES.every((k) => Number.isInteger(s[k]))) { a.cached++; for (const k of CACHE_FIGURES) a[k] += s[k]; }
    if (Number.isInteger(s.input) && Number.isInteger(s.output)) { a.tokened++; a.input += s.input; a.output += s.output; }
    if (s.surviving > 0) a.found++;
    if (Number.isInteger(s.read)) { a.measured++; a.read += s.read; a.outside += s.outside; }
    by.set(s.role, a);
  }
  return [...by.values()].sort((x, y) => y.reviews - x.reviews || x.role.localeCompare(y.role)).map((a) => {
    const enough = a.reviews >= MIN_REVIEWS;
    return { role: a.role, reviews: a.reviews, tokened: a.tokened,
      input: a.tokened ? a.input / a.tokened : null, output: a.tokened ? a.output / a.tokened : null,
      cached: a.cached, ...Object.fromEntries(CACHE_FIGURES.map((k) => [k, a.cached ? a[k] / a.cached : null])),
      found: enough ? a.found / a.reviews : null, outside: enough && a.read ? a.outside / a.read : null, enough, measured: a.measured };
  });
}

// A finder-eval results.json read for its seats' recall on the main set.  -> Map(role -> [{ label, hits, known, recall, unfinished }])
export function replayRecall(path) {
  const file = existsSync(path) && statSync(path).isDirectory() ? join(path, 'results.json') : path;
  let run;
  try { run = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`cannot read the finder-eval results ${file}: ${e.message}`); }
  if (!Array.isArray(run?.seats) || !Array.isArray(run?.picked?.main) || !run.results || typeof run.results !== 'object') throw new Error(`${file} is not a finder-eval results.json (no seats, picked.main or results)`);
  const out = new Map();
  for (const s of run.seats) {
    const role = REVIEW_ROLES[s.seat] ?? s.seat;
    const sc = seatScore(run.picked.main, run.results[s.label] ?? {});
    out.set(role, [...(out.get(role) ?? []), { label: s.label, hits: sc.hits, known: sc.known, recall: sc.recall, unfinished: sc.unfinished.length }]);
  }
  return { file, evalFile: run.evalFile ?? null, recall: out };
}

const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
const tokens = (x) => (x == null ? '—' : x >= 10000 ? `${Math.round(x / 1000)}k` : String(Math.round(x)));

export function renderReport({ rounds, days, replay = null }) {
  const figs = seatFigures(rounds);
  if (replay) for (const role of replay.recall.keys()) if (!figs.some((f) => f.role === role)) figs.push({ role, reviews: 0, tokened: 0, input: null, output: null, cached: 0, cache_write: null, cache_read: null, tool_calls: null, found: null, outside: null, enough: false, measured: 0 });
  const head = ['Seat', 'Reviews', 'Input/review', 'Output/review', 'Cache writes/review', 'Cache reads/review', 'Tool calls/review', 'With a surviving finding', 'Read outside its route', ...(replay ? ['Recall on the replay set'] : [])];
  const rows = figs.map((f) => {
    const toks = f.tokened && f.tokened < f.reviews ? ` (${f.tokened} read)` : '';
    const some = f.cached && f.cached < f.reviews ? ` (${f.cached} recorded)` : '';
    const cache = CACHE_FIGURES.map((k) => (f.cached ? `${tokens(f[k])}${some}` : 'not recorded'));
    const shares = f.enough
      ? [pct(f.found), f.measured ? pct(f.outside) : 'not recorded']
      : [`too few to estimate (under ${MIN_REVIEWS} reviews)`, ''];
    const recall = replay ? [(replay.recall.get(f.role) ?? []).map((r) => `${r.known ? `${r.hits}/${r.known} ${pct(r.recall)}` : '—'}${r.unfinished ? `, ${r.unfinished} not finished` : ''} (${r.label})`).join('; ') || 'not in the replay'] : [];
    return [f.role, String(f.reviews), f.tokened ? `${tokens(f.input)}${toks}` : 'not recorded', f.tokened ? tokens(f.output) : 'not recorded', ...cache, ...shares, ...recall];
  });
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => c.padEnd(width[i])).join('  ').trimEnd();
  const tickets = new Set(rounds.map((l) => l.ticket).filter(Boolean)).size;
  return [`Finder seats over the last ${days} days: ${rounds.length} review rounds in ${tickets} tickets.`,
    ...(replay ? [`Recall: the known P0 and P1 findings each seat found in ${replay.evalFile ?? replay.file}'s main set (${replay.file}).`] : []),
    '', line(head), ...(rows.length ? rows.map(line) : ['No recorded round lists its finder seats.']), '',
    'Tokens are per review the seat ran in. Input holds the cache writes and reads. A surviving finding is one refutation confirmed. Read outside its route: the share of the files the seat read that are not among the changed files Phase 2 routed to it (every changed file for correctness, simplicity and codex).',
  ].join('\n') + '\n';
}

function parseArgs(argv) {
  const o = { days: DEFAULT_DAYS, replay: null, state: null };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i + 1];
    if (argv[i] === '--days' && /^\d+$/.test(v ?? '') && Number(v) > 0) { o.days = Number(v); i++; }
    else if (argv[i] === '--replay' && v) { o.replay = v; i++; }
    else if (argv[i] === '--state' && v) { o.state = v; i++; }
    else throw new Error('usage: seat-report.mjs [--days <n>] [--replay <finder-eval --out dir | results.json>] [--state <dir>]');
  }
  return o;
}

export async function main(argv) {
  try {
    const o = parseArgs(argv);
    const state = o.state ?? (await import('./desk-env.mjs')).stateDir();
    const replay = o.replay ? replayRecall(o.replay) : null;
    process.stdout.write(renderReport({ rounds: seatRounds(state, o.days), days: o.days, replay }));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
