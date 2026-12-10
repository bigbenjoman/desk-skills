// suite: related pick (which suites a large tests/related.sh run takes within its limit)
// layer: L1
// tests/related_pick.mjs's pickLarge() on made-up suites and durations.
import { pickLarge } from './related_pick.mjs';
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const fit = (o) => { const r = pickLarge({ suites: ['test_a.sh', 'test_b.sh', 'test_c.sh', 'test_d.sh', 'test_lint.sh'], limit: 100, ...o }); return [r.run.join(' '), r.left.join(' ')]; };
t('DS-1539 AC3 pickLarge: direct suites before shorter others, shortest first, skipping one that does not fit', fit({ direct: ['test_c.sh', 'test_d.sh'], seconds: { 'test_a.sh': 1, 'test_b.sh': 40, 'test_c.sh': 80, 'test_d.sh': 60, 'test_lint.sh': 10 } }), ['test_a.sh test_d.sh test_lint.sh', 'test_b.sh test_c.sh']);
t('DS-1539 AC3 pickLarge: the always-run and changed suites run past the limit, and then nothing else does', fit({ changed: ['test_b.sh'], direct: ['test_a.sh'], seconds: { 'test_a.sh': 1, 'test_b.sh': 500, 'test_lint.sh': 10 } }), ['test_b.sh test_lint.sh', 'test_a.sh test_c.sh test_d.sh']);
t('DS-1539 AC3 pickLarge: a suite with no recorded seconds counts as 30', fit({ limit: 75, seconds: { 'test_lint.sh': 10 } }), ['test_a.sh test_b.sh test_lint.sh', 'test_c.sh test_d.sh']);
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
