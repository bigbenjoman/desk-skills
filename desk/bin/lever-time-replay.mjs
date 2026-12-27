// How often each config §3b "Lever time test" setting would pass, hold and turn off a lever with no effect
// on time and one 60% slower, replayed on the tickets this computer's lever evaluations recorded. It prints
// and writes nothing.
//
// Each simulated trial draws both its sides from the recorded tickets' hours, first start to merge, with
// replacement, the lever's side multiplied by the effect. It is judged by the evaluation's own estimate and
// rule (levers-evaluate.mjs timeEstimate, decide) with every check but time met, first at the layer's minimum
// tickets a side, then every LOOK_EVERY more, up to the maximum, where a lever that has not passed is turned
// off. Both settings judge the same draws. The same seed and evidence print the same figures.
//
//   import { replay, recordedTickets, replayLines } from './lever-time-replay.mjs'
//   node lever-time-replay.mjs [--seed <text>] [--trials <n>]
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as E from './desk-env.mjs';
import { isMain } from './is-main.mjs';
import { DECISION_RULE } from './lever-registry.mjs';
import { seedOf } from './lever-stats.mjs';
import { decide, evidenceDir, timeEstimate } from './levers-evaluate.mjs';
import { autopilotRoot, readJsonl } from './levers-view.mjs';
import { ticketHours, timeMissing } from './phase0-report.mjs';
import { seededRandom } from './seeded-random.mjs';

export const SETTINGS = Object.freeze(['current', 'balanced']);
export const EFFECTS = Object.freeze([{ name: 'no effect on time', times: 1 }, { name: '60% slower', times: 1.6 }]);
const LOOK_EVERY = 30;
const SEED = 'lever-time';
const TRIALS = 200;
const HOUR_MS = 3_600_000;

// Every ticket in the lever evidence of the repos whose state folders are `states`, once each: as the newest
// evaluation that counted it recorded it, else as the newest that left it out. Those with a time are `used`;
// the rest are counted in `left` by why, an evaluation's own reason first. A red base's repair is no ticket
// and is in neither, told by its key where the evidence carries no flag. The id leaves the batch out, as
// archiving a batch renames it, and takes the first admission, as moving a ticket to another admits it again.
//   -> { used: [{ slug, hours }], left: { <reason>: n } }
export function recordedTickets(states) {
  const files = states.flatMap((state) => {
    try { return readdirSync(evidenceDir(state)).filter((f) => f.endsWith('.jsonl')).map((f) => ({ f, path: join(evidenceDir(state), f) })); } catch { return []; }
  }).sort((a, b) => (a.f < b.f ? -1 : a.f > b.f ? 1 : 0));
  const tickets = new Map();
  for (const { path } of files) {
    for (const r of readJsonl(path).rows) {
      if (r.base_red_repair || E.isSpellKey(r.key)) continue;
      const id = `${r.slug}|${r.key}|${r.first_admitted_at ?? r.admitted_at ?? ''}`;
      const had = tickets.get(id);
      if (!had || had.excluded || !r.excluded) tickets.set(id, r);
    }
  }
  const used = [];
  const left = {};
  for (const [, r] of [...tickets].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const why = r.excluded ?? timeMissing(r);
    if (why) left[why] = (left[why] ?? 0) + 1;
    else used.push({ slug: r.slug, hours: ticketHours(r) });
  }
  return { used, left };
}

// The ticket counts a trial starting at `minN` a side is judged at.
const looksFrom = (minN) => {
  const out = [];
  for (let n = minN; n < DECISION_RULE.max_per_arm; n += LOOK_EVERY) out.push(n);
  return [...out, DECISION_RULE.max_per_arm];
};

// A drawn ticket as the time estimate reads one: merged `hours` after its only start.
const asRow = (t, on, times) => ({ slug: t.slug, on, merged_at: new Date(t.hours * times * HOUR_MS).toISOString(), start_records: [{ at: new Date(0).toISOString() }] });

// What the rule says of a trial on `time` alone at `n` tickets a side, every other check met.
const judge = (time, n, minN) => decide({
  state: 'trial', n: { on: n, off: n }, minN, maxN: DECISION_RULE.max_per_arm, now: 0, holdbackWeeks: 4, guardrails: [], time,
  mechanism: { metric: 'met', min_benefit: -0.1, est: -1, lo90: -1, hi90: -1, p_benefit: 1 }, cost: { ratio: 0.5, lo90: 0.5, hi90: 0.5 },
}).decision;

// `trials` simulated trials of each effect, from each distinct layer minimum, on the `used` tickets.
//   -> [{ min, effect, setting, looks: [{ n, passed, held, off }] }], each look's three shares summing to 1:
//      the trials passed by then, those still held and those turned off
export function replay(used, { seed = SEED, trials = TRIALS } = {}) {
  const out = [];
  for (const minN of [...new Set(Object.values(DECISION_RULE.min_per_arm))].sort((a, b) => a - b)) {
    const looks = looksFrom(minN);
    for (const { name, times } of EFFECTS) {
      const tally = Object.fromEntries(SETTINGS.map((s) => [s, looks.map((n) => ({ n, passed: 0, held: 0, off: 0 }))]));
      for (let i = 0; i < trials; i++) {
        const of = `${seed}|${minN}|${name}|${i}`;
        const random = seededRandom(seedOf(of));
        const side = (on, by) => Array.from({ length: DECISION_RULE.max_per_arm }, () => asRow(used[Math.floor(random() * used.length)], on, by));
        const on = side(true, times);
        const off = side(false, 1);
        const passed = {};
        looks.forEach((n, k) => {
          const open = SETTINGS.filter((s) => !passed[s]);
          const time = open.length ? timeEstimate([...on.slice(0, n), ...off.slice(0, n)], { seed: `${of}|${n}`, scope: 'replay', test: 'balanced' }) : null;
          for (const s of open) {
            const d = judge({ ...time, test: s }, n, minN);
            if (d === 'adopt') passed[s] = true;
            else tally[s][k][d === 'revert' ? 'off' : 'held'] += 1;
          }
          for (const s of SETTINGS) if (passed[s]) tally[s][k].passed += 1;
        });
      }
      for (const s of SETTINGS) out.push({ min: minN, effect: name, setting: s, looks: tally[s].map((l) => ({ n: l.n, passed: l.passed / trials, held: l.held / trials, off: l.off / trials })) });
    }
  }
  return out;
}

const pct = (x) => `${Math.round(x * 100)}%`.padStart(4);
const layersAt = (min) => Object.entries(DECISION_RULE.min_per_arm).filter(([, n]) => n === min).map(([l]) => l).join(' and ');

// What the command prints for the tickets `recordedTickets` gave.
export function replayLines({ used, left }, { seed = SEED, trials = TRIALS } = {}) {
  const count = Object.values(left).reduce((a, b) => a + b, 0);
  const why = Object.entries(left).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`).join(', ');
  const lines = [`tickets: ${used.length} used, ${count} left out${why ? ` (${why})` : ''}`];
  if (!used.length) return [...lines, 'no recorded ticket has a time, so there is nothing to replay'];
  lines.push(`seed ${seed}, ${trials} simulated trials a line, every check but time taken as met`,
    `a trial is judged at its minimum tickets a side, then every ${LOOK_EVERY} more; desk judges daily, so a real trial has more chances to pass`);
  let head = null;
  for (const r of replay(used, { seed, trials })) {
    const h = `${layersAt(r.min)} levers, ${r.effect}`;
    if (h !== head) lines.push('', h);
    head = h;
    for (const l of [r.looks[0], r.looks.at(-1)]) lines.push(`  ${r.setting.padEnd(8)}  by ${String(l.n).padStart(3)} a side: passed ${pct(l.passed)}  held ${pct(l.held)}  turned off ${pct(l.off)}`);
  }
  return lines;
}

if (isMain(import.meta.url, process.argv[1])) {
  const args = process.argv.slice(2);
  const opts = {};
  let bad = args.length % 2 === 1;
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === '--seed' && args[i + 1]) opts.seed = args[i + 1];
    else if (args[i] === '--trials' && /^[1-9]\d*$/.test(args[i + 1] ?? '')) opts.trials = Number(args[i + 1]);
    else bad = true;
  }
  if (bad) { console.error('usage: lever-time-replay.mjs [--seed <text>] [--trials <n>]'); process.exit(2); }
  const tickets = recordedTickets(E.configuredRepos(E.deskConfigRoot()).map((c) => join(autopilotRoot(), c.slug)));
  for (const l of replayLines(tickets, opts)) console.log(l);
  if (!tickets.used.length) process.exitCode = 1;
}
