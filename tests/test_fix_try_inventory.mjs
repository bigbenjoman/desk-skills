// suite: fix-try inventory (each CI-red and conflict try and base-red repair run, with its cause, dollars and outcome)
// layer: L1
// covers: desk/bin/fix-try-inventory.mjs desk/bin/rework.mjs
// Two repos' queues and archive, the round logs of their tickets and the ledger's lines of those runs, in
// tests/fixtures/fix-try-inventory. T-1 merged, T-2 parked with every kind of missing field, T-3 is open;
// base-red-main landed and base-red-feat-x did not.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, runInventory } from '../desk/bin/fix-try-inventory.mjs';
import { ticketRework } from '../desk/bin/rework.mjs';
import { readUsageLog } from '../desk/bin/usage-ledger.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fix-try-inventory');
const batch = (dir) => ({ queue: join(dir, 'queue.json'), state: dir });
const repo = (name) => ({ slug: `acme__${name}`, branch: 'main', batches: [batch(join(FIX, name))] });
const entries = readUsageLog(join(FIX, 'usage.jsonl'));
const now = Date.parse('2026-12-12T12:00:00Z');
const run = (argv = [], o = {}) => runInventory(parseArgs(argv), { now, repos: [repo('shop'), repo('web')], entries, ...o });

const { inventory: v, text } = run();
const start = (r) => (r.started ? r.dollars : 'not started');
const rows = (name, kinds) => v.rows.filter((r) => r.repo === `acme__${name}` && kinds.includes(r.kind));

// ---- AC1: each try once, with its start's dollars, the carried part apart, and its outcome ----
const tries = rows('shop', ['checks', 'conflict']);
t('AC1 a try\'s start, what carried it on (a resume and a handoff) apart, and its outcome', tries.filter((r) => r.ticket === 'T-1').map((r) => [r.try, r.kind, r.at, r.head.slice(0, 4), r.cause, start(r), r.carried, r.outcome]), [
  [1, 'checks', '2026-12-01T10:00:00Z', 'a1a1', 'CI red', 3.5, 3, 'merged'],
  [2, 'checks', '2026-12-02T08:00:00Z', 'a2a2', 'CI red', 'not started', null, 'merged'],
  [1, 'conflict', '2026-12-02T10:00:00Z', 'a3a3', 'conflict', 2, 0, 'merged'],
]);
t('AC1 a carried start that recorded no cost is counted, and the PR is still open', tries.filter((r) => r.ticket === 'T-3').map((r) => [r.try, r.cause, start(r), r.carried, r.lost, r.outcome]), [[2, 'CI red', 6, 0, 1, 'still open']]);
t('AC1 every repo is in the one run, a same-named ticket of another repo kept apart', rows('web', ['conflict']).map((r) => [r.ticket, r.cause, start(r), r.outcome]), [['T-1', 'conflict', 'not started', 'still open']]);
t('AC1 a wider window lists the older try, at a head a later try left', run(['--days', '60']).inventory.rows.filter((r) => r.ticket === 'T-3').map((r) => [r.try, r.outcome]), [[1, 'later checks try at c1c1c1c1c1c1'], [2, 'still open']]);

// ---- AC2: a missing field makes a try unknown, its dollars apart ----
t('AC2 each missing field is named', tries.filter((r) => r.ticket === 'T-2').map((r) => [r.try, r.kind, r.cause, r.missing, start(r), r.total, r.outcome]), [
  [1, 'checks', 'unknown', ['checks'], 1, 1, 'later checks try at b4b4b4b4b4b4'],
  [2, 'checks', 'unknown', ['head'], 1.5, 1.5, 'later checks try at b4b4b4b4b4b4'],
  [1, 'conflict', 'unknown', ['base_sha', 'merge_base'], 'not started', 0, 'parked or stuck'],
  [3, 'checks', 'unknown', ['start cost'], null, 5, 'parked or stuck'],
]);
t('AC2 the unknown dollars and count are printed apart', text.includes('Unknown, in no cause above:\n  unknown: $7.50 ($5.00 of it carried on), $0.36 a day, 5 listed, 1 not started, 2 with no start cost recorded\n'), true);
t('AC2 a try with no readable time is said', text.includes('Left out, with no readable time: 1 try\n'), true);

// ---- AC3: the repairs' ledger runs ----
t('AC3 each run of a repair, main or a feature branch, with its dollars and whether it landed', v.rows.filter((r) => r.ticket.startsWith('base-red-')).map((r) => [r.ticket.slice(9, 15), r.kind, r.cause, r.dollars, r.outcome]), [
  ['main-2', 'repair', 'base red (main)', 5.25, 'landed'],
  ['main-2', 'checks', 'base red (main)', 2, 'merged'],
  ['feat-x', 'repair', 'base red (feature branch)', 3, 'not landed'],
  ['feat-x', 'repair', 'unknown', null, 'not landed'],
  ['main-2', 'repair', 'base red (main)', 1, 'landing not recorded'],
]);

// ---- AC4: the dollars by day, repo and cause against the ledger ----
t('AC4 each day and repo: CI red, conflict, base red main and feature, unknown, other tries, the ledger, the difference', v.daily.map((d) => [d.day, d.repo, ...Object.values(d.by), d.ledger, d.difference]), [
  ['2026-12-01', 'acme__shop', 6.5, 0, 0, 0, 0, 0, 4.5, -2],
  ['2026-12-02', 'acme__shop', 0, 2, 0, 0, 0, 0, 2, 0],
  ['2026-12-03', 'acme__shop', 0, 0, 0, 0, 7.5, 4, 11.5, 0],
  ['2026-12-04', 'acme__shop', 6, 0, 7.25, 0, 0, 0, 13.25, 0],
  ['2026-12-05', 'acme__shop', 0, 0, 0, 3, 0, 0, 3, 0],
  ['2026-12-06', 'acme__web', 0, 0, 1, 0, 0, 0, 1, 0],
  ['2026-12-07', 'acme__shop', 0, 0, 0, 0, 0, 0, 8, 8],
]);
t('AC4 the differences are printed, with what the ledger holds elsewhere', [text.includes('differ from the ledger\'s on 2 lines above.'), text.includes('$2.00 was carried on in sessions the ledger holds as resumes or fresh starts'), text.includes('1 ledger run recorded no cost')], [true, true, true]);
t('AC4 a match is said', run([], { repos: [repo('web')], entries: entries.filter((l) => l.repo === 'acme__web') }).text.includes('The dollars match the ledger\'s.\n'), true);

// ---- AC5: rework's own figures beside the matches it now returns ----
const s = (at, o = {}) => ({ at, stage: 'task', first: true, cost: 1, known: true, result: 1, end: null, limited: false, ...o });
const checks = (at) => ({ kind: 'checks', at, head: `h${at}` });
const twoTries = { fix_tries: [checks('2026-12-01T01:00:00Z'), checks('2026-12-01T03:00:00Z')] };
const parked = { end: { kind: 'AUTOPILOT_PARK', value: 'which copy?' } };
const r = ticketRework([s('2026-12-01T00:00:00Z', { stage: '0' }), s('2026-12-01T02:00:00Z', parked), s('2026-12-01T02:30:00Z', { stage: '0' }), s('2026-12-01T04:00:00Z'), s('2026-12-01T05:00:00Z', { stage: 'resume' })], twoTries);
t('AC5 the figures are what they were', [r.share, r.by_cause, r.by_class], [4 / 5, { 'CI red': 2, other: 1, killed: 1 }, { 'application defect': 2, 'missing decision': 1,'runner or resource': 1 }]);
t('a start of another cause ends a try, and a resume carries it on', r.tries.map((m) => [m.head, m.start.at, m.carried.map((c) => c.at)]), [['h2026-12-01T01:00:00Z', '2026-12-01T02:00:00Z', []], ['h2026-12-01T03:00:00Z', '2026-12-01T04:00:00Z', ['2026-12-01T05:00:00Z']]]);
const first = ticketRework([s('2026-12-01T02:00:00Z')], twoTries);
t('a first start sent as a try is matched, and is still no rework', [first.tries.length, first.share, first.by_cause], [1, 0, {}]);

// ---- reading the queues ----
const dir = scratch('fix-try-inventory-');
mkdirSync(join(dir, 'bad'));
writeFileSync(join(dir, 'bad', 'queue.json'), '{');
writeFileSync(join(dir, 'queue.json'), '{"tickets":{}}');
writeFileSync(join(dir, 'queue.archive.json'), '{');
t('a queue or archive that does not read is named, and the rest goes on', run([], { repos: [{ slug: 'x', branch: 'main', batches: [batch(join(dir, 'bad')), batch(dir), batch(join(dir, 'none'))] }, repo('web')] }).text.split('\n')[1], `Could not read, so left out: ${join(dir, 'bad', 'queue.json')}, ${join(dir, 'queue.archive.json')}`);
const twice = { ...repo('shop'), batches: [batch(join(FIX, 'shop')), { queue: join(FIX, 'shop', 'queue.json'), state: dir }] };
t('a try held by two batches is listed once, by the one whose logs hold its start', run([], { repos: [twice, repo('web')] }).inventory.rows, v.rows);
t('arguments', [parseArgs([]).days, parseArgs(['--days', '7']).days, ...[['--days', '0'], ['--days'], ['--x', '1']].map((a) => { try { parseArgs(a); return 'parsed'; } catch { return 'refused'; } })], [21, 7, 'refused', 'refused', 'refused']);

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
