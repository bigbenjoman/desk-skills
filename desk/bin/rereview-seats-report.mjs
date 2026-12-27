#!/usr/bin/env node
// What later review rounds would have missed on the smaller panel (rereview-seats.mjs comparedSeats), from
// the comparison rounds the pass recorded (findings.mjs), so running fewer seats can be judged on evidence.
//
//   node rereview-seats-report.mjs [--days <n>] [--state <dir>]     every recorded round unless --days says
//
// A round is complete when every seat finished and every finding was refuted; only a complete round that
// left a seat out says anything about leaving it out. Per left-out seat, over those rounds: how many left it
// out, the confirmed P0s and P1s that would have been missed, and the input and output tokens it used, which
// leaving it out would have saved. Every miss is then listed, those of incomplete rounds marked.
import { isMain } from './is-main.mjs';
import { seatRounds } from './seat-report.mjs';

// The figures over `rounds` (seatRounds).
//   -> { complete, incomplete, whole, unrecorded, seats: [{ role, rounds, misses, tokened, input, output }],
//        misses: [{ ticket, round, head, complete, seats, severity, where, title }] }
// `whole` counts the complete rounds whose smaller panel left nobody out, and `unrecorded` the later rounds
// that recorded no comparison. A miss two seats raised counts once for each.
export function comparisonFigures(rounds) {
  const later = rounds.filter((l) => l.round >= 2 && l.reviewer !== 'audit');
  const compared = later.filter((l) => l.comparison);
  const isComplete = (l) => l.comparison.incomplete.length === 0;
  const done = compared.filter(isComplete);
  const weighed = done.filter((l) => l.comparison.left_out.length);
  const by = new Map();
  for (const l of weighed) for (const role of l.comparison.left_out) {
    const a = by.get(role) ?? { role, rounds: 0, misses: 0, tokened: 0, input: 0, output: 0 };
    a.rounds++;
    a.misses += l.comparison.misses.filter((m) => m.seats.includes(role)).length;
    const use = l.seats.find((s) => s.role === role);
    if (Number.isInteger(use?.input) && Number.isInteger(use?.output)) { a.tokened++; a.input += use.input; a.output += use.output; }
    by.set(role, a);
  }
  return { complete: weighed.length, whole: done.length - weighed.length, incomplete: compared.length - done.length, unrecorded: later.length - compared.length,
    seats: [...by.values()].sort((x, y) => y.misses - x.misses || x.role.localeCompare(y.role)),
    misses: compared.flatMap((l) => l.comparison.misses.map((m) => ({ ticket: l.ticket, round: l.round, head: l.head, complete: isComplete(l), ...m }))) };
}

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function renderComparison(rounds, days = null) {
  const f = comparisonFigures(rounds);
  const all = { role: 'all left out', rounds: f.seats.reduce((n, s) => n + s.rounds, 0), misses: f.misses.filter((m) => m.complete).length,
    tokened: f.seats.reduce((n, s) => n + s.tokened, 0), input: f.seats.reduce((n, s) => n + s.input, 0), output: f.seats.reduce((n, s) => n + s.output, 0) };
  const unread = (s) => (s.tokened < s.rounds ? ` (not recorded for ${s.rounds - s.tokened} of ${s.rounds} runs)` : '');
  const row = (s) => [s.role, String(s.rounds), String(s.misses), ...(s.tokened ? [s.input.toLocaleString('en-US'), `${s.output.toLocaleString('en-US')}${unread(s)}`] : ['not recorded', 'not recorded'])];
  const table = [['Seat left out', 'Runs', 'Misses', 'Input tokens', 'Output tokens'], ...f.seats.map(row), ...(f.seats.length > 1 ? [row(all)] : [])];
  const width = table[0].map((_, i) => Math.max(...table.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => c.padEnd(width[i])).join('  ').trimEnd();
  const missLine = (m) => `  ${m.severity} ${m.where ?? 'no file named'}${m.title ? ` ${m.title}` : ''} · ${m.seats.join(', ')} · ${m.ticket} round ${m.round}${m.id ? ` ${m.id}` : ''} at ${String(m.head).slice(0, 7)}${m.complete ? '' : ' (incomplete round, not in the table)'}`;
  return [
    `Smaller panel on later review rounds, ${days == null ? 'every recorded round' : `the last ${plural(days, 'day')}`}: ${plural(f.complete, 'complete round')}.`,
    `Not weighed: ${f.incomplete} incomplete, ${f.whole} where the smaller panel was the whole panel, ${f.unrecorded} with no comparison recorded.`,
    '', ...(f.seats.length ? table.map(line) : ['No complete round left a seat out.']),
    '', ...(f.misses.length ? ['Misses, each a confirmed P0 or P1 only left-out seats raised:', ...f.misses.map(missLine)] : ['No misses.']),
    '', "Tokens are the seat's own, in total; refuting its findings is not included.",
  ].join('\n') + '\n';
}

function parseArgs(argv) {
  const o = { days: null, state: null };
  for (let i = 0; i < argv.length; i += 2) {
    const v = argv[i + 1];
    if (argv[i] === '--days' && /^\d+$/.test(v ?? '') && Number(v) > 0) o.days = Number(v);
    else if (argv[i] === '--state' && v) o.state = v;
    else throw new Error('usage: rereview-seats-report.mjs [--days <n>] [--state <dir>]');
  }
  return o;
}

export async function main(argv) {
  try {
    const o = parseArgs(argv);
    const state = o.state ?? (await import('./desk-env.mjs')).stateDir();
    process.stdout.write(renderComparison(seatRounds(state, o.days ?? Infinity), o.days));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
