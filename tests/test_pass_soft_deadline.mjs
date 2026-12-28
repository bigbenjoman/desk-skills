// suite: pass soft deadline: the share of the supervisor's limit after which a pass defers what can wait
// layer: L1
import {
  PASS_LIMIT_ENV,
  SOFT_SHARE,
  UNTIMED_LATER_MS,
  deferredLine,
  softDeadline,
  softGate,
  startNeed,
  startsDeferred,
} from '../desk/bin/pass/soft-deadline.mjs';
import { withNoIo } from './pass_phase_trap.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const run = withNoIo(() => {
  // ---- the deadline
  t('the supervisor names the limit in DESK_PASS_LIMIT_MS', PASS_LIMIT_ENV, 'DESK_PASS_LIMIT_MS');
  t('the soft deadline is 80% of the limit', SOFT_SHARE, 0.8);
  t('a 20-minute limit from t=1000 gives a deadline 16 minutes later', softDeadline('1200000', 1000), 1000 + 16 * 60 * 1000);
  t('no limit, as a pass run by hand has, gives no deadline', softDeadline(undefined, 1000), null);
  t('an empty limit gives no deadline', softDeadline('', 1000), null);
  for (const bad of ['abc', '0', '-5', 'Infinity']) t(`a limit of ${JSON.stringify(bad)} gives no deadline`, softDeadline(bad, 1000), null);
  t('an unknown start gives no deadline', softDeadline('1200000', NaN), null);

  // ---- the gate
  {
    let now = 0;
    const said = [];
    const g = softGate({ deadline: 100, now: () => now, say: (l) => said.push(l) });
    t('before the deadline nothing is deferred and nothing said', [g.defer('starting workers'), said, g.deferred], [false, [], []]);
    now = 100;
    t('at the deadline the work is deferred', g.defer('starting workers'), true);
    t('asked again, it is still deferred', g.defer('starting workers'), true);
    t('each deferred work is said once, as deferred past the soft deadline', said, [deferredLine('starting workers')]);
    t('the line says the next pass does it', said[0], 'deferred: past soft deadline — starting workers; the next pass does it');
    g.defer('the daily levers evaluation');
    t('every deferred work is kept, once each, in order', g.deferred, ['starting workers', 'the daily levers evaluation']);
  }
  {
    const said = [];
    const g = softGate({ deadline: null, now: () => Number.MAX_SAFE_INTEGER, say: (l) => said.push(l) });
    t('with no deadline nothing is ever deferred', [g.defer('starting workers'), g.defer('a scan', 120_000), said, g.deferred], [false, false, [], []]);
  }
  {
    let now = 880;
    const said = [];
    const g = softGate({ deadline: 1000, now: () => now, say: (l) => said.push(l) });
    t('work that needs 120 ms starts with exactly that left', [g.defer('a scan', 120), said], [false, []]);
    now = 881;
    t('and is deferred with less, while work that needs none still starts', [g.defer('a scan', 120), g.defer('starting workers'), said, g.deferred], [true, false, [deferredLine('a scan')], ['a scan']]);
  }

  // ---- the starts: one more only while the hard limit covers it and the later steps
  const times = { starts: [60, 90, 70], later: [100, 300, 200] };
  t('AC1 a pass that has begun starts goes by the longest of the recent ones', startNeed(times, [], 1), { start: 90, later: 300 });
  t('AC1 and by its own longest where that is longer', startNeed(times, [80, 120]), { start: 120, later: 300 });
  t('one that has begun none goes by the middle, so a few slow passes never stop every start', startNeed(times), { start: 70, later: 200 });
  t('with no pass timed yet, the later steps are taken as the slowest measured', startNeed({ starts: [], later: [] }), { start: 0, later: UNTIMED_LATER_MS });
  {
    let now = 0;
    const said = [];
    const gate = softGate({ deadline: 800, now: () => now, say: (l) => said.push(l) });
    const ask = (o = {}) => startsDeferred(gate, { hard: 1000, times, begun: 2, waiting: () => 5, now: () => now, ...o });
    now = 610;
    t('AC1 a start goes ahead with exactly the time it and the later steps need', [ask(), said, gate.deferred], [false, [], []]);
    now = 611;
    t('AC1 with less, no more start', ask(), 'short');
    t('AC1 the line says how many wait for the next pass', said.map((l) => l.endsWith('left; 5 tickets wait for the next pass')), [true]);
    t('it is kept as deferred, as past the soft deadline', gate.deferred, ['starting workers: the tickets not yet started stay queued']);
    t('asked again, it says nothing more', [ask(), said.length], ['short', 1]);
    t('a pass run by hand, with no limit, never stops starting', startsDeferred(softGate({ deadline: null }), { hard: null, times, waiting: () => 1 }), false);
  }
  {
    const said = [];
    const gate = softGate({ deadline: 800, now: () => 800, say: (l) => said.push(l) });
    t('past the soft deadline no start is made, whatever the recent passes took', startsDeferred(gate, { hard: 1000, times: { starts: [1], later: [1] }, waiting: () => 1, now: () => 800 }), 'past');
    t('and the line says so', said, ['deferred: past soft deadline — starting workers; 1 ticket waits for the next pass']);
  }
});
t('the deadline and the gate start no process and write nothing', [run.threw, run.calls], [null, []]);

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
