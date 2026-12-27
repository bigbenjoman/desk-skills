// suite: shared-cause replay (past second review repairs in the file the one before was sent for, what the next review found there, and their dollars)
// layer: L2
// covers: desk/bin/shared-cause-replay.mjs desk/bin/fix-try-inventory.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from '../desk/bin/fix-try-inventory.mjs';
import { sharedCauseBrief } from '../desk/bin/fix-tries.mjs';
import { replayText, sharedCauses } from '../desk/bin/shared-cause-replay.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('shared-cause-replay-');
const state = join(T, 'state');
for (const d of ['logs', 'workers', 'reviews']) mkdirSync(join(state, d), { recursive: true });
const sha = (c) => c.repeat(40);
const day = (d, h = 0) => `2026-12-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00Z`;
const p1 = (text, sev = 'P1') => ({ sev, text });
const review = (head, at, findings, o = {}) => ({ try: 1, kind: 'review', head: sha(head), at, ...(findings ? { findings } : {}), ...o });
const PAY = [p1('`src/pay.ts:12` the refund skips a held order')], PAY2 = [p1('src/pay.ts:80 the credit skips a held order', 'P0')], TAX = [p1('src/tax.ts:4 rate rounded twice')];
const pair = (now = PAY2, before = PAY) => [review('a', day(5, 1), before), review('b', day(5, 5), now)];

// The results file of review `run`, round 3 at `head`.
const results = (key, head, run, where) => {
  mkdirSync(join(state, 'reviews', key), { recursive: true });
  writeFileSync(join(state, 'reviews', key, `desk-review-results-${run}.json`), JSON.stringify({ sha: sha(head), round: 3, since: sha('b'), gaps: 0, skipped_files: 0, seats: [{ role: 'correctness', agent: 'x', vendor: 'claude', status: 'ran' }],
    findings: where.map(([severity, at, result = 'CONFIRMED'], i) => ({ id: `F${i}`, seat: 'correctness', severity, where: at, title: 'x', result, refuted_by: 'codex', semantic: true })) }));
};
// Round 3 of a review at `head`, as findings.mjs records it, and its results file. `o` adds to its line.
const round = (key, head, at, { p0 = 0, p1: n = 0, where = null, ...o } = {}) => {
  const run = `${head}-${key.toLowerCase()}`;
  writeFileSync(join(state, 'workers', `${key}.findings.jsonl`), `${JSON.stringify({ ticket: key, round: 3, reviewer: 'pr', head: sha(head), p0, p1: n, p2: 0, fixed: 0, carried: false, review_run: run, at, ...o })}\n`, { flag: 'a' });
  if (where) results(key, head, run, where);
};
// A worker's start for each time given, costing the dollars given, in its own log round.
const starts = (key, ...runs) => runs.forEach(([at, usd], i) => writeFileSync(join(state, 'logs', `${key}.log${i === runs.length - 1 ? '' : `.round${i + 1}`}`), [
  { type: 'desk_spawn', session: `${key}-${i}`, stage: 'task', model: 'default', effort: 'default', at }, { type: 'system', subtype: 'init', session_id: `${key}-${i}` },
  { type: 'result', is_error: false, duration_ms: 1000, total_cost_usd: usd }].map((l) => JSON.stringify(l)).join('\n')));

const TICKETS = {
  // The next review's results file names the file again; its two repairs cost $2 and $3.
  'A-1': pair(),
  // The next review was clean.
  'A-2': pair(),
  // The next review found a P1 in another file, and its rejected P0 in this one does not count.
  'A-3': pair(),
  // The next review's results are gone, but the third repair quoted them; the carried round is no review.
  'A-4': [...pair(), review('c', day(5, 9), PAY)],
  // No review is recorded after it.
  'A-5': pair(),
  // The first repair's review was recovered after the next one ran, which was clean.
  'A-6': pair(),
  // The only later review was recovered, so when it ran is not known.
  'A-7': pair(),
  // Two reviews' results are of one commit, round and counts: its line names its own, or names none.
  'A-8': pair(),
  'A-9': pair(),
  'B-1': pair(TAX),
  'B-2': pair([p1('src/pay.ts:80 unused export', 'P2')]),
  // Only one is the pass's own: the first was withdrawn, or the second is the person's.
  'B-3': [review('a', day(5, 1), PAY, { withdrawn: day(5, 2) }), review('b', day(5, 5), PAY2)],
  'B-4': [review('a', day(5, 1), PAY), review('b', day(5, 5), PAY2, { person: true })],
  'M-1': pair(null),
  'M-2': pair(PAY2, null),
  'M-3': pair([p1('the refund is applied twice')]),
  'O-1': [review('a', '2026-10-01T00:00:00Z', PAY), review('b', '2026-10-02T00:00:00Z', PAY2)],
};
starts('A-1', [day(5, 2), 2], [day(5, 6), 3]);
round('A-1', 'c', day(5, 8), { p1: 1, where: [['P1', 'src/pay.ts:90']] });
round('A-2', 'c', day(5, 8));
round('A-3', 'c', day(5, 8), { p1: 1, where: [['P1', 'src/tax.ts:9'], ['P0', 'src/pay.ts:3', 'REJECTED']] });
round('A-4', 'd', day(5, 7), { carried: true });
round('A-4', 'c', day(5, 8), { p1: 1 });
round('A-5', 'b', day(5, 6), { p1: 1 });
round('A-6', 'a', day(5, 7), { p1: 1, where: [['P1', 'src/pay.ts:12']], backfilled: true });
round('A-6', 'c', day(5, 8));
round('A-7', 'c', day(5, 8), { p1: 1, where: [['P1', 'src/pay.ts:90']], backfilled: true });
for (const [key, o] of [['A-8', {}], ['A-9', { review_run: null }]]) {
  results(key, 'c', 'a-self', [['P1', 'src/tax.ts:9']]);
  round(key, 'c', day(5, 8), { p1: 1, where: [['P1', 'src/pay.ts:90']], ...o });
}

const queue = join(T, 'queue.json');
const added = { state: 'done', added_at: '2026-01-01T00:00:00Z' };
writeFileSync(queue, JSON.stringify({ tickets: Object.fromEntries(Object.entries(TICKETS).map(([key, fix_tries]) => [key, { key, ...added, fix_tries }])) }));
// An archive an earlier batch left holds A-1 too, with the same repairs.
writeFileSync(join(T, 'queue.archive.json'), JSON.stringify({ tickets: { 'A-1': { key: 'A-1', ...added, fix_tries: TICKETS['A-1'] } } }));
const repos = [{ slug: 'acme__shop', gh: 'acme/shop', branch: 'main', batches: [{ queue, state }] }];
const now = Date.parse(day(12));
const got = sharedCauses({ ...parseArgs([]), now, repos }), text = replayText(got);
const of = (p) => got.repairs.filter((r) => r.ticket.startsWith(p));

t('AC5 the cases are the ones whose brief asks, by the same rule', of('').filter((r) => r.files.length).map((r) => r.ticket),
  Object.entries(TICKETS).filter(([key, tries]) => key !== 'O-1' && sharedCauseBrief({ key, fix: tries[1], fix_tries: tries.slice(0, 2) }).length).map(([key]) => key));
t('AC5 each names its file', of('A').map((r) => r.files), Array(9).fill(['src/pay.ts']));
t('AC5 whether the next review found another P0 or P1 in that file, null where that is not known', of('A').map((r) => [r.ticket, r.again]), [['A-1', true], ['A-2', false], ['A-3', false], ['A-4', true], ['A-5', null], ['A-6', false], ['A-7', null], ['A-8', true], ['A-9', null]]);
t('AC5 what the repair and the one before it cost, null where not known', of('A').slice(0, 2).map((r) => [r.cost, r.before]), [[3, 2], [null, null]]);
t('AC5 one in other files, or quoting a P2, is no case and misses nothing; one not the pass\'s second is not listed', of('B').map((r) => [r.ticket, r.files, r.missing]), [['B-1', [], null], ['B-2', [], null]]);
t('AC5 those with missing records, and why', of('M').map((r) => [r.ticket, r.missing]), [['M-1', 'it recorded nothing it quoted'], ['M-2', 'the repair before it recorded nothing it quoted'], ['M-3', 'a P0 or P1 it or the repair before it quoted names no file']]);
t('AC5 one made before the window is left out', of('O').length, 0);
t('AC5 a wider window lists it', sharedCauses({ ...parseArgs(['--days', '90']), now, repos }).repairs.some((r) => r.ticket === 'O-1'), true);

t('AC5 the report counts them', text.split('\n').slice(0, 4), ['Second review repairs, 2026-11-21 to 2026-12-12 (UTC): 14', '  same file as the repair before: 9', '  other files, or no P0 or P1 in both: 2', '  missing records: 3']);
t('AC5 lists each case', text.split('\n').find((l) => l.includes(' A-1 '))?.trim().replace(/ {2,}/g, ' | '), 'acme__shop | A-1 | 2026-12-05T05:00:00Z | another P0 or P1 | $3.00 | $2.00 | src/pay.ts');
t('AC5 and gives the rate, over the known, and the cost', ['The next review found another P0 or P1 in that file: 3 of 6 (50%), and 3 not known', 'What the repairs cost: $3.00 (8 not known), and the repairs before them $2.00 (8 not known)'].map((l) => text.split('\n').includes(l)), [true, true]);
t('AC5 and each missing record', text.includes('Missing records, in no figure above:\n  acme__shop M-1 at 2026-12-05T05:00:00Z: it recorded nothing it quoted\n'), true);
t('no repair prints no rate', replayText(sharedCauses({ days: 21, now, repos: [] })).includes('in that file: 0 of 0, and 0 not known'), true);

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
