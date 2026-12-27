// suite: raise hold count (the ready tickets a raise to the top of §4 Priority would hold, as a dry pass)
// layer: L1
// covers: desk/bin/raise-holds.mjs desk/bin/spawn-order.mjs
// raiseHolds and raiseHoldCount over queue fixtures handed in, never read from disk: which ready tickets
// priorityHold would hold behind a raised ticket, in each batch that has it waiting, and the line that says so.
import { raiseHolds } from '../desk/bin/spawn-order.mjs';
import { raiseHoldCount, raiseHoldLine } from '../desk/bin/raise-holds.mjs';

let fails = 0;
const t = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want), ok = g === w;
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`);
};

// ---- raiseHolds: priorityHold run with the raised ticket the one waiting ----------------------------
const files = { R: ['a.js', 'b.js'], X: ['a.js'], Y: ['c.js'], Z: ['b.js'] };
const rank = (k) => ({ R: 0, X: 3, Y: 3, Z: 0 })[k];
const opts = (mode, more = {}) => ({ mode, rank, ready: ['R', 'X', 'Y', 'Z'], files: (k) => files[k] ?? [], ...more });
t('strict holds every ready ticket it outranks', raiseHolds('R', opts('strict')).map((h) => h.key), ['X', 'Y']);
t('soft holds only those sharing a file with it', raiseHolds('R', opts('soft')).map((h) => [h.key, h.why]), [['X', 'it is held, and shares a.js']]);
t('off holds none', raiseHolds('R', opts('off')), []);
t('a ticket at the same rank is never held', raiseHolds('R', opts('strict')).some((h) => h.key === 'Z'), false);
t('one that blocks the raised ticket is not held by it', raiseHolds('R', opts('strict', { blocks: (a, b) => a === 'X' && b === 'R' })).map((h) => h.key), ['Y']);
t('soft: a raised ticket that cannot start soon holds none', raiseHolds('R', opts('soft', { soon: () => false })), []);
t('soft: a hold already lapsed stays lapsed', raiseHolds('R', opts('soft', { released: (k, h) => k === 'X' && h === 'R' })), []);
t('strict ignores both', raiseHolds('R', opts('strict', { soon: () => false, released: () => true })).map((h) => h.key), ['X', 'Y']);

// ---- raiseHoldCount: each batch that has the raised ticket waiting, read from what is handed in -------
const config = (mode, maxH = '2') => ({ mode, maxH, priority: ['customfield_1', 'P0=1', 'P1=2', 'P2=3', 'P3=4'], appendOnly: () => ['messages/*.json'] });
const tk = (key, more = {}) => ({ key, state: 'triaged', ...more });
const standing = { 'D-1': tk('D-1'), 'D-2': tk('D-2'), 'D-3': tk('D-3', { state: 'running', spawned_at: 'x' }), 'D-7': tk('D-7') };
const queues = [
  { slug: 'acme__x', batch: null, q: { tickets: standing } },
  { slug: 'acme__x', batch: 'night', q: { tickets: { 'D-4': tk('D-4'), 'D-5': tk('D-5', { open_questions: 1 }), 'D-6': tk('D-6', { holds: ['D-9'] }), 'D-8': tk('D-8') } } },
];
const rec = { 'D-1': ['src/a.js'], 'D-2': ['src/c.js'], 'D-3': ['src/a.js'], 'D-4': ['src/a.js'], 'D-5': ['src/a.js'], 'D-6': ['src/a.js'], 'D-7': ['./src/a.js', 'tests/x.test.js'], 'D-8': ['src/c.js'] };
const triage = (batch, key) => ({ priority: key === 'D-1' || key === 'D-4' ? 'P3' : 'P2', files_in_scope: rec[key] ?? [] });
const count = (value, mode, more = {}) => raiseHoldCount({ slug: 'acme__x', key: 'D-1', value, queues, triage, config: config(mode), ...more });

t('a value below the two highest is no raise', count('P2', 'strict'), null);
t('nor is a value §4 Priority does not list', count('P9', 'strict'), null);
const strict = count('P0', 'strict');
t('strict: every ready ticket in its own batch, none running', strict.held.map((h) => [h.key, h.batch]), [['D-2', null], ['D-7', null]]);
t('a ready ticket in another batch is never held, as that batch never weighs it', strict.held.some((h) => h.batch === 'night'), false);
t('it reads the value case-blind', count('p1', 'strict').held.length, 2);
const soft = count('P1', 'soft');
t('soft: only a ready ticket sharing a file, ./ and a test file not counted', soft.held.map((h) => h.key), ['D-7']);
t('the limit is read with it', [soft.mode, soft.maxH], ['soft', 2]);
t('off: none', count('P0', 'off').held, []);
const parked = [{ ...queues[0], q: { tickets: { ...standing, 'D-1': tk('D-1', { open_questions: 1 }) } } }, queues[1]];
const spent = (key) => [{ ...queues[0], q: { tickets: { ...standing, [key]: tk(key, { usage_paused: { type: 'credit:vercel-token-pass', resets_at: null } }) } } }, queues[1]];
t('DS-1762 a raised ticket out of credit holds no shared file, and one out of credit is not ready to be held', [count('P1', 'soft', { queues: spent('D-1') }).held, count('P0', 'strict', { queues: spent('D-7') }).held.map((h) => h.key)], [[], ['D-2']]);
t('soft: a raised ticket waiting on a question holds no shared file', count('P1', 'soft', { queues: parked }).held, []);
const lapsed = [{ ...queues[0], q: { tickets: { ...standing, 'D-7': tk('D-7', { priority_holds: { 'D-1': { since: 'a', released: 'b' } } }) } } }, queues[1]];
t('soft: a hold behind it already lapsed is not counted', count('P1', 'soft', { queues: lapsed }).held, []);
const night = raiseHoldCount({ slug: 'acme__x', key: 'D-4', value: 'P0', queues, triage, config: config('strict') });
t('a ticket raised in a named batch holds there only, none asking or blocked', night.held.map((h) => [h.key, h.batch]), [['D-8', 'night']]);
t('a raised ticket in no queue holds none', raiseHoldCount({ slug: 'acme__x', key: 'D-99', value: 'P0', queues, triage, config: config('strict') }).queued, false);
t('a repo with no queue says the count could not be read', count('P0', 'strict', { queues: [] }).unread, 'there is no desk queue for acme__x');
t('a queue that did not read says so', count('P0', 'strict', { queues: [{ slug: 'acme__x', batch: null, error: 'queue.json is not JSON' }] }).unread, 'queue.json is not JSON');

// ---- the line -----------------------------------------------------------------------------------------
const MODE = '§3b "Queue order: priority"';
const MAX = '§3b "Queue order: priority hold limit (hours)"';
t('it names the tickets held and the hold limit', raiseHoldLine(strict),
  `hold count: D-1 at P0 would hold 2 ready tickets behind it: D-2, D-7 (${MODE} strict); a strict hold has no limit: each waits until D-1 starts`);
t('and a named batch beside each it holds there', raiseHoldLine(night),
  `hold count: D-4 at P0 would hold 1 ready ticket behind it: D-8 (batch night) (${MODE} strict); a strict hold has no limit: each waits until D-4 starts`);
t('soft names the hours from the row', raiseHoldLine(soft),
  `hold count: D-1 at P1 would hold 1 ready ticket behind it: D-7 (${MODE} soft); each hold lapses after 2 h (${MAX})`);
t('and says when a hold never lapses', raiseHoldLine(count('P1', 'soft', { config: config('soft', '0') })).endsWith(`the holds never lapse (${MAX} is 0)`), true);
t('a raise that holds none says so', raiseHoldLine(count('P0', 'soft', { triage: (b, k) => ({ priority: 'P2', files_in_scope: [k] }) })),
  `hold count: D-1 at P0 holds no ready ticket (${MODE} soft); each hold lapses after 2 h (${MAX})`);
t('so does one with priority off', raiseHoldLine(count('P0', 'off')), `hold count: D-1 at P0 holds no ready ticket: ${MODE} is off`);
t('a count not read says so, and that the raise goes on', raiseHoldLine(count('P0', 'strict', { queues: [] })),
  'hold count: could not be read (there is no desk queue for acme__x), so which ready tickets D-1 at P0 would hold is not known; the raise goes on');
t('no raise, no line', raiseHoldLine(null), null);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
