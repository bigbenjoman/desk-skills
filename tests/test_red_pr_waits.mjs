// suite: desk-q home names a ticket whose own PR has been red for 2 hours while its fix try waits
// layer: L1
// covers: desk/bin/desk-q-model.mjs
import { RED_PR_WAIT_MS, redPrWaits } from '../desk/bin/desk-q-model.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const NOW = Date.parse('2026-12-09T12:00:00Z');
const at = (h) => new Date(NOW - h * 3_600_000).toISOString();
const row = (key, fix, more = {}) => ({ k: 'ready', t: { key, state: 'triaged', fix, ...more } });
const repo = (...rows) => ({ rows });

t('the wait is 2 hours', RED_PR_WAIT_MS, 2 * 3_600_000);
{
  const r = repo(
    row('DIRTY', { pr: 10, kind: 'review', at: at(3) }, { pr_status: { pr: 10, mergeState: 'DIRTY', checks: [] } }),
    row('CHECKS', { pr: 11, kind: 'review', at: at(2.5) }, { pr_status: { pr: 11, mergeState: 'BLOCKED', checks: [{ name: 'ci', status: 'completed', conclusion: 'failure' }] } }),
    row('CONFLICTING', { pr: 17, kind: 'review', at: at(2) }, { pr_status: { pr: 17, mergeable: 'CONFLICTING', mergeState: 'UNKNOWN', checks: [] } }),
    row('STARTED', { pr: 18, kind: 'conflict', at: at(6), started: at(5) }),
    row('PARKED', { pr: 19, kind: 'conflict', at: at(6) }, { state: 'parked' }),
    row('UNREAD', { pr: 12, kind: 'conflict', at: at(4) }),
    row('SOON', { pr: 13, kind: 'conflict', at: at(1) }),
    row('GREEN', { pr: 14, kind: 'review', at: at(5) }, { pr_status: { pr: 14, mergeState: 'CLEAN', checks: [{ name: 'ci', conclusion: 'success' }] } }),
    row('RUNNING', { pr: 15, kind: 'conflict', at: at(5) }, { state: 'running' }),
    row('DONE', { pr: 16, kind: 'conflict', at: at(5), finished: at(1) }),
    row('NEW', null),
  );
  t('DS-1496 AC3 each ticket waiting 2 hours or more on a PR in conflict or failing checks, longest first',
    redPrWaits(r, NOW).map((w) => `${w.key} #${w.pr} ${w.red} ${w.ms / 3_600_000}h`),
    ['STARTED #18 in conflict 6h', 'UNREAD #12 in conflict 4h', 'DIRTY #10 in conflict 3h', 'CHECKS #11 failing checks 2.5h', 'CONFLICTING #17 in conflict 2h']);
  t('DS-1496 AC3 a try whose worker stopped and that waits for one again is named as waiting to carry on, the rest to start',
    redPrWaits(r, NOW).map((w) => `${w.key} ${w.waits}`), ['STARTED to carry on', 'UNREAD to start', 'DIRTY to start', 'CHECKS to start', 'CONFLICTING to start']);
}
t('DS-1496 AC3 a repo with no rows names none', redPrWaits({}, NOW), []);

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
