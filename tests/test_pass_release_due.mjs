// suite: pass release due: live driver exclusions and a one-pass fallback
// layer: L1
import { dueRelease } from '../desk/bin/pass/release-due.mjs';
import { blockerThrough } from '../desk/bin/batch-state.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const held = (more = {}) => ({ key: 'X-1', state: 'parked', park: { question: 'held by orchestrator: blocked by S-1, O-1' }, held_by: 'S-1|O-1', ...more });
const tickets = { 'S-1': { state: 'done', result: { pr: 1 } }, 'O-1': { state: 'done', result: { pr: 2 } } };
const through = (p) => blockerThrough(tickets[p], () => 'MERGED');
const stamp = { at: '2026-12-16T10:00:00Z', blockers: ['O-1', 'S-1'] };

t('AC1 a driver-excluded hold is released in this pass', dueRelease(held({ held_outside: 'O-1' }), true, through), 'excluded');
t('a planned hold gives a live driver one pass', dueRelease(held(), true, through), 'driver');
t('a due hold the driver missed is released next pass', dueRelease(held({ release_due: stamp }), true, through), 'missed');
t('no driver releases immediately', dueRelease(held(), false, through), 'pass');
t('blocker order does not restart the wait', dueRelease(held({ held_by: 'O-1|S-1', release_due: stamp }), true, through), 'missed');
t('a different predecessor list starts a new wait', dueRelease(held({ held_by: 'S-1', release_due: stamp }), true, through), 'driver');
const openSpine = (p) => blockerThrough(tickets[p], (n) => n === 1 ? 'OPEN' : 'MERGED');
for (const live of [false, true]) {
  t(`AC2 an open spine stays held (driver=${live})`, dueRelease(held(), live, openSpine), null);
  t(`AC2 an excluded hold with an open spine stays held (driver=${live})`, dueRelease(held({ held_outside: 'O-1' }), live, openSpine), null);
  t(`AC2 an old due stamp cannot override an open spine (driver=${live})`, dueRelease(held({ release_due: stamp }), live, openSpine), null);
}
t('an unknown blocker stays held', dueRelease(held({ held_by: 'missing' }), true, through), null);
t('an already released ticket is left alone', dueRelease(held({ state: 'triaged', park: null }), true, through), null);
t('a bare hold stays with its own release path', dueRelease(held({ held_by: null, park: { question: 'held by orchestrator' } }), true, through), null);

process.exit(fails ? 1 : 0);
