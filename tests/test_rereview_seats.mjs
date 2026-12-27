// suite: rereview-seats lever (desk-review's seats per round on each arm, the shadow sample, and the smaller panel's comparison report)
// layer: L2
// covers: desk/bin/rereview-seats.mjs desk/bin/rereview-seats-report.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickSeats, comparedSeats, shadowSampled, seatsLines, SHADOW_RATE } from '../desk/bin/rereview-seats.mjs';
import { comparisonFigures, renderComparison } from '../desk/bin/rereview-seats-report.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const PANEL = ['correctness', 'security', 'api', 'requirements', 'simplicity', 'codex'];
const run = (o) => pickSeats({ panel: PANEL, ...o }).run;

t('DS-2040 AC1 narrow, round 2, nothing open: correctness, security, requirements and codex run', run({ arm: 'narrow', round: 2 }), ['correctness', 'security', 'requirements', 'codex']);
t('AC3 narrow, round 2, simplicity has an open finding: it runs too', run({ arm: 'narrow', round: 2, open: ['simplicity'] }), ['correctness', 'security', 'requirements', 'simplicity', 'codex']);
t('narrow, round 1: the whole panel', run({ arm: 'narrow', round: 1, lines: 10, files: 1 }), PANEL);
t('AC5 narrow+small, round 1 under 100 lines in 16 files: only correctness and requirements', run({ arm: 'narrow+small', round: 1, lines: 99, files: 16 }), ['correctness', 'requirements']);
t('AC6 narrow+small, round 1 of 100 lines: the whole panel', run({ arm: 'narrow+small', round: 1, lines: 100, files: 2 }), PANEL);
t('AC6 narrow+small, round 1 in 17 files: the whole panel', run({ arm: 'narrow+small', round: 1, lines: 20, files: 17 }), PANEL);
t('narrow+small, round 1 with no size given: the whole panel', run({ arm: 'narrow+small', round: 1 }), PANEL);
t('narrow+small, round 2: as narrow', run({ arm: 'narrow+small', round: 2, open: ['api'] }), run({ arm: 'narrow', round: 2, open: ['api'] }));
t('AC7 config: the whole panel on every round', [1, 2, 3].map((round) => run({ arm: 'config', round, lines: 5, files: 1 })), [PANEL, PANEL, PANEL]);
t('an arm desk does not know: the whole panel', run({ arm: 'wide', round: 2 }), PANEL);
t('a seat open but not routed is not added', run({ arm: 'narrow', round: 2, open: ['frontend'], panel: ['correctness', 'codex'] }), ['correctness', 'codex']);
t('the dropped seats are the rest of the panel', pickSeats({ arm: 'narrow', round: 2, open: ['api'], panel: PANEL }).dropped, ['simplicity']);

// The smaller panel a whole-panel round is weighed against.
t('DS-2040 AC1 a comparison round keeps security, correctness, codex, requirements and each seat with an open finding', comparedSeats({ round: 2, panel: PANEL, open: ['api'] }), { kept: ['correctness', 'security', 'api', 'requirements', 'codex'], left_out: ['simplicity'] });
t('DS-2040 AC2 a routed panel without security does not gain it', comparedSeats({ round: 2, panel: ['correctness', 'tests', 'requirements', 'codex'] }), { kept: ['correctness', 'requirements', 'codex'], left_out: ['tests'] });
t('DS-2040 round 1, and a round whose arm already narrows the panel, are not comparison rounds', [comparedSeats({ round: 1, panel: PANEL }), comparedSeats({ arm: 'narrow', round: 2, panel: PANEL })], [null, null]);

// AC8: on a seeded fixture of on-arm rounds, the dropped seats run in shadow on the sampled rounds at the rate.
const N = 2000;
const rounds = Array.from({ length: N }, (_, i) => ({ key: `${i.toString(16).padStart(40, '0')}:2`, round: 2 }));
const lines = rounds.map((r) => seatsLines({ arm: 'narrow', key: r.key, round: r.round, panel: PANEL }));
const sampled = lines.filter((l) => l[2] !== 'shadow: none');
t('AC8 the rate is 10%', SHADOW_RATE, 0.1);
t('AC8 the sampled share of 2000 rounds is within two points of the rate', Math.abs(sampled.length / N - SHADOW_RATE) < 0.02, true);
t('AC8 a sampled round runs every dropped seat in shadow, and skips none', sampled.every((l) => l[2] === 'shadow: api simplicity' && l[3] === 'skip: none'), true);
t('AC8 an unsampled round skips them all', lines.filter((l) => l[2] === 'shadow: none').every((l) => l[3] === 'skip: api simplicity'), true);
t('AC8 the sample is the same on a rerun of the round', rounds.slice(0, 50).every((r, i) => shadowSampled(r.key) === (lines[i][2] !== 'shadow: none')), true);
t('DS-2040 AC3 a comparison round runs every routed seat, none in shadow or skipped, and prints its smaller panel', seatsLines({ arm: 'config', key: rounds.find((r, i) => lines[i][2] !== 'shadow: none').key, round: 2, panel: PANEL }),
  ['arm: config', `run: ${PANEL.join(' ')}`, 'shadow: none', 'skip: none', 'comparison: {"kept":["correctness","security","requirements","codex"],"left_out":["api","simplicity"]}']);
t('DS-2040 a round 1 prints no comparison', seatsLines({ arm: 'config', key: 'k', round: 1, panel: PANEL }).length, 4);

// The command a worker runs reads its arm from the ticket's pin.
const cli = (args, values) => spawnSync('node', [join(ROOT, 'desk/bin/desk-env-cli.mjs'), 'seats', ...args], { encoding: 'utf8', env: { ...process.env, DESK_LEVER_VALUES: values ?? '' } });
const ok = cli(['--round', '2', '--panel', PANEL.join(','), '--key', 'a'.repeat(40), '--open', 'simplicity'], 'rereview-seats=narrow');
t('desk-env seats reads the pin\'s arm', [ok.status, ok.stdout.split('\n').slice(0, 2)], [0, ['arm: narrow', 'run: correctness security requirements simplicity codex']]);
const none = cli(['--round', '2', '--panel', PANEL.join(','), '--key', 'a'.repeat(40)]);
t('desk-env seats with no value on the pin runs the whole panel', none.stdout.split('\n').slice(0, 2), ['arm: config', `run: ${PANEL.join(' ')}`]);
t('desk-env seats refuses a missing key', cli(['--round', '2', '--panel', 'correctness']).status, 2);

// ---- DS-2040 AC7: the report over recorded rounds
const use = (role, input, output) => ({ role, surviving: 0, input, output });
const AT = new Date().toISOString();
let n = 0;
const rec = (comparison, o = {}) => ({ ticket: 'DS-1', round: 2, reviewer: 'self', head: (++n).toString(16).padStart(40, '0'), p0: 0, p1: 0, p2: 0, fixed: 0, carried: false, refuter_vendor: null,
  seats: [use('correctness', 9000, 90), use('api', 1000, 10), use('simplicity', 200, 2)], ...(comparison ? { comparison } : {}), run: 's', at: AT, ...o });
const cmp = (o = {}) => ({ left_out: ['api', 'simplicity'], misses: [], incomplete: [], ...o });
const miss = (o = {}) => ({ id: 'F1', seats: ['api'], severity: 'P1', where: 'src/a.ts:12', title: 'drops the tenant filter', ...o });
const recorded = [
  rec(cmp({ misses: [miss()] })),
  rec(cmp({ misses: [miss({ id: 'F2', seats: ['api', 'simplicity'], severity: 'P0' })] }), { seats: [use('api', null, null), use('simplicity', 300, 3)] }),
  rec(cmp({ misses: [miss({ id: 'F3', where: 'src/late.ts:1' })], incomplete: ['codex died'] })),
  rec(cmp({ left_out: [] })),
  rec(null),
  rec(null, { round: 1 }),
];
const figs = comparisonFigures(recorded);
t('AC7 complete rounds, and those not weighed', [figs.complete, figs.incomplete, figs.whole, figs.unrecorded], [2, 1, 1, 1]);
t('AC7 misses and tokens by left-out seat, over complete rounds, a miss two seats raised counted for each', figs.seats,
  [{ role: 'api', rounds: 2, misses: 2, tokened: 1, input: 1000, output: 10 }, { role: 'simplicity', rounds: 2, misses: 1, tokened: 2, input: 500, output: 5 }]);
const state = scratch('rereview-seats-');
mkdirSync(join(state, 'workers'));
writeFileSync(join(state, 'workers', 'DS-1.findings.jsonl'), recorded.map((l) => JSON.stringify(l)).join('\n') + '\n');
const report = (...args) => spawnSync(process.execPath, [join(ROOT, 'desk/bin/rereview-seats-report.mjs'), ...args], { encoding: 'utf8' });
const out = report('--state', state);
const has = (re) => re.test(out.stdout);
t('AC7 the report prints the complete rounds', [out.status, has(/^Smaller panel on later review rounds, every recorded round: 2 complete rounds\.$/m)], [0, true]);
t('AC7 a seat whose tokens were not read says so', has(/^api +2 +2 +1,000 +10 \(not recorded for 1 of 2 runs\)$/m), true);
t('AC7 the total counts each miss once', has(/^all left out +4 +2 +1,500 +15 /m), true);
t('AC7 each miss names its finding, seats, ticket and round', has(/^ {2}P1 src\/a\.ts:12 drops the tenant filter · api · DS-1 round 2 F1 at 0000000$/m), true);
t('AC7 a miss of an incomplete round is listed and marked, not counted', has(/src\/late\.ts:1 .*\(incomplete round, not in the table\)$/m), true);
t('the report with nothing recorded says so', /0 complete rounds\.[^]*No complete round left a seat out\.[^]*No misses\./.test(renderComparison([])), true);
t('the report refuses an unknown flag', report('--weeks', '2').status, 2);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
