// suite: pass soft deadline: the share of the supervisor's limit after which a pass defers what can wait
// layer: L1
import {
  PASS_LIMIT_ENV,
  SOFT_SHARE,
  deferredLine,
  softDeadline,
  softGate,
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
});
t('the deadline and the gate start no process and write nothing', [run.threw, run.calls], [null, []]);

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
