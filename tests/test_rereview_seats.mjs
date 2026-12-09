// suite: rereview-seats lever (desk-review's seats per round on each arm, and the shadow sample)
// layer: L1
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickSeats, shadowSampled, seatsLines, SHADOW_RATE } from '../desk/bin/rereview-seats.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const PANEL = ['correctness', 'security', 'api', 'requirements', 'simplicity', 'codex'];
const run = (o) => pickSeats({ panel: PANEL, ...o }).run;

t('AC2 narrow, round 2, nothing open: only correctness and codex run', run({ arm: 'narrow', round: 2 }), ['correctness', 'codex']);
t('AC3 narrow, round 2, simplicity has an open finding: correctness and simplicity, not the other Claude finders', run({ arm: 'narrow', round: 2, open: ['simplicity'] }), ['correctness', 'simplicity', 'codex']);
t('AC4 narrow, round 2, an open requirements gap: requirements runs beside correctness', run({ arm: 'narrow', round: 3, gaps: 1 }), ['correctness', 'requirements', 'codex']);
t('narrow, round 1: the whole panel', run({ arm: 'narrow', round: 1, lines: 10, files: 1 }), PANEL);
t('AC5 narrow+small, round 1 under 100 lines in 16 files: only correctness and requirements', run({ arm: 'narrow+small', round: 1, lines: 99, files: 16 }), ['correctness', 'requirements']);
t('AC6 narrow+small, round 1 of 100 lines: the whole panel', run({ arm: 'narrow+small', round: 1, lines: 100, files: 2 }), PANEL);
t('AC6 narrow+small, round 1 in 17 files: the whole panel', run({ arm: 'narrow+small', round: 1, lines: 20, files: 17 }), PANEL);
t('narrow+small, round 1 with no size given: the whole panel', run({ arm: 'narrow+small', round: 1 }), PANEL);
t('narrow+small, round 2: as narrow', run({ arm: 'narrow+small', round: 2, open: ['security'] }), ['correctness', 'security', 'codex']);
t('AC7 config: the whole panel on every round', [1, 2, 3].map((round) => run({ arm: 'config', round, lines: 5, files: 1 })), [PANEL, PANEL, PANEL]);
t('an arm desk does not know: the whole panel', run({ arm: 'wide', round: 2 }), PANEL);
t('a seat open but not routed is not added', run({ arm: 'narrow', round: 2, open: ['frontend'] }), ['correctness', 'codex']);
t('requirements is not added on a gap where it was not routed', pickSeats({ arm: 'narrow', round: 2, gaps: 2, panel: ['correctness', 'codex'] }).run, ['correctness', 'codex']);
t('the dropped seats are the rest of the panel', pickSeats({ arm: 'narrow', round: 2, open: ['api'], panel: PANEL }).dropped, ['security', 'requirements', 'simplicity']);

// AC8: on a seeded fixture of on-arm rounds, the dropped seats run in shadow on the sampled rounds at the rate.
const N = 2000;
const rounds = Array.from({ length: N }, (_, i) => ({ key: `${i.toString(16).padStart(40, '0')}:2`, round: 2 }));
const lines = rounds.map((r) => seatsLines({ arm: 'narrow', key: r.key, round: r.round, panel: PANEL }));
const sampled = lines.filter((l) => l[2] !== 'shadow: none');
t('AC8 the rate is 10%', SHADOW_RATE, 0.1);
t('AC8 the sampled share of 2000 rounds is within two points of the rate', Math.abs(sampled.length / N - SHADOW_RATE) < 0.02, true);
t('AC8 a sampled round runs every dropped seat in shadow, and skips none', sampled.every((l) => l[2] === 'shadow: security api requirements simplicity' && l[3] === 'skip: none'), true);
t('AC8 an unsampled round skips them all', lines.filter((l) => l[2] === 'shadow: none').every((l) => l[3] === 'skip: security api requirements simplicity'), true);
t('AC8 the sample is the same on a rerun of the round', rounds.slice(0, 50).every((r, i) => shadowSampled(r.key) === (lines[i][2] !== 'shadow: none')), true);
t('AC8 a config round drops nothing, so nothing runs in shadow', seatsLines({ arm: 'config', key: rounds.find((r, i) => lines[i][2] !== 'shadow: none').key, round: 2, panel: PANEL }), ['arm: config', `run: ${PANEL.join(' ')}`, 'shadow: none', 'skip: none']);

// The command a worker runs reads its arm from the ticket's pin.
const cli = (args, values) => spawnSync('node', [join(ROOT, 'desk/bin/desk-env-cli.mjs'), 'seats', ...args], { encoding: 'utf8', env: { ...process.env, DESK_LEVER_VALUES: values ?? '' } });
const ok = cli(['--round', '2', '--panel', PANEL.join(','), '--key', 'a'.repeat(40), '--open', 'simplicity'], 'rereview-seats=narrow');
t('desk-env seats reads the pin\'s arm', [ok.status, ok.stdout.split('\n').slice(0, 2)], [0, ['arm: narrow', 'run: correctness simplicity codex']]);
const none = cli(['--round', '2', '--panel', PANEL.join(','), '--key', 'a'.repeat(40)]);
t('desk-env seats with no value on the pin runs the whole panel', none.stdout.split('\n').slice(0, 2), ['arm: config', `run: ${PANEL.join(' ')}`]);
t('desk-env seats refuses a missing key', cli(['--round', '2', '--panel', 'correctness']).status, 2);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
