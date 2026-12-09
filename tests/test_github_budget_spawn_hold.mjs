// suite: github-budget-spawn-hold (the opt-in machine row that holds new spawns while the GitHub budget is low)
// layer: L1
// covers: desk/bin/gh-budget.mjs desk/bin/health.mjs desk/bin/pass/eligibility.mjs desk/bin/clears-when.mjs desk/bin/behaviours.mjs desk/bin/machine.mjs
// Scripted budget files and machine profiles in a scratch directory, on a fixed clock: the
// pure hold (spawnHold), health.mjs's read of it (budgetHold), the pass's spawn gate (decideEligibility)
// and the jitter a park on GitHub's limit waits (transientTimer). Nothing touches GitHub or your real ~/.claude.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('github-budget-spawn-hold-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MACHINE = join(T, 'machine.md');
process.env.DESK_MIRROR_DIR = join(T, 'mirror');
mkdirSync(process.env.DESK_MIRROR_DIR, { recursive: true });
const B = await import('../desk/bin/gh-budget.mjs');
const H = await import('../desk/bin/health.mjs');
const E = await import('../desk/bin/desk-env.mjs');
const { runSteps } = await import('../desk/bin/pass/run-phase.mjs');
const { decideEligibility } = await import('../desk/bin/pass/eligibility.mjs');
const { transientTimer, withGhJitter } = await import('../desk/bin/clears-when.mjs');
const { BEHAVIOURS, behaviourOf, registryProblems } = await import('../desk/bin/behaviours.mjs');

const NOW = Date.parse('2026-12-06T12:00:00Z');
const S = NOW / 1000;
const iso = (s) => new Date(s * 1000).toISOString();
const ENV = { DESK_GH_IDENTITY: 'login t' };

// ---- the hold itself -------------------------------------------------------------------------------
const fig = (remaining, resetIn, limit = 5000) => ({ remaining, limit, reset: S + resetIn });
t('an empty bucket resetting in an hour holds, with no reserve', B.spawnHold({ core: fig(0, 3600) }, { now: NOW }), { resource: 'core', remaining: 0, limit: 5000, reset: S + 3600, kept: 0 });
t('with no reserve, a bucket with calls left holds nothing', B.spawnHold({ core: fig(10, 3600) }, { now: NOW }), null);
t('AC2 below the reserve (700 of 5000, under 750) holds', B.spawnHold({ core: fig(700, 3600) }, { share: B.RESERVE_SHARE, now: NOW })?.kept, 750);
t('AC2 above the reserve holds nothing', B.spawnHold({ core: fig(800, 3600) }, { share: B.RESERVE_SHARE, now: NOW }), null);
t('AC2 a reset 10 minutes away or nearer holds nothing', [600, 300].map((s) => B.spawnHold({ core: fig(0, s) }, { now: NOW })), [null, null]);
t('AC2 a reset just over 10 minutes away holds', B.spawnHold({ core: fig(0, 601) }, { now: NOW })?.resource, 'core');
t('AC2 GraphQL low holds too', B.spawnHold({ core: fig(4000, 3600), graphql: fig(0, 1800) }, { now: NOW })?.resource, 'graphql');
t('AC2 of two low buckets, the one resetting last holds', B.spawnHold({ core: fig(0, 1800), graphql: fig(0, 3000) }, { now: NOW })?.reset, S + 3000);
t('AC2 a low bucket resetting soon does not hold while another resets late', B.spawnHold({ core: fig(0, 300), graphql: fig(4000, 3000) }, { now: NOW }), null);
t('AC4 no figure read holds nothing', B.spawnHold({ core: null, graphql: null }, { now: NOW }), null);

// ---- health.mjs's read, from the machine profile and the mirror's budget file -----------------------
const profile = (rows) => {
  writeFileSync(process.env.DESK_MACHINE, `# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n${Object.entries(rows).map(([k, v]) => `| \`${k}\` | \`${v}\` | test |`).join('\n')}\n`);
  E.forgetMachineProfile();
};
const reading = (remaining, reset) => ({ limit: 5000, remaining, used: 5000 - remaining, reset, at: new Date(NOW).toISOString(), source: 'mirror' });
const budget = (buckets) => writeFileSync(B.budgetFile(), JSON.stringify({ 'login t': Object.fromEntries(Object.entries(buckets).map(([r, x]) => [r, { readings: [reading(...x)] }])) }));
const hold = () => H.budgetHold(ENV, { now: NOW });

budget({ core: [0, S + 3600] });
profile({ 'github-mirror': 'on' });
t('AC1 the row unset (off): a used-up budget holds nothing', hold(), null);
profile({ 'github-mirror': 'on', 'github-budget-hold': 'off' });
t('AC1 the row off: nothing held', hold(), null);
profile({ 'github-mirror': 'on', 'github-budget-hold': 'on' });
const h = hold();
t('AC2 the row on and core used up an hour from its reset: held until the reset', [h?.resource, h?.until], ['core', iso(S + 3600)]);
t('AC2 its line says it holds until the reset time', h?.text, `the GitHub budget holds new spawns until its reset at ${iso(S + 3600)}: core has 0 of 5000 left, used up (machine profile row github-budget-hold)`);
budget({ core: [0, S + 300] });
t('AC2 the reset 5 minutes away: nothing held', hold(), null);
budget({ core: [700, S + 3600] });
t('with the reserve off, 700 left holds nothing', hold(), null);
profile({ 'github-mirror': 'on', 'github-budget-hold': 'on', 'github-reserve': 'on' });
t('AC2 with github-reserve on, 700 left is under its 750 and holds', hold()?.text?.includes('core has 700 of 5000 left, under the 750 kept in reserve'), true);
budget({ core: [4000, S + 3600], graphql: [100, S + 2400] });
t('AC2 GraphQL under the reserve holds, named as GraphQL', [hold()?.resource, /GraphQL has 100 of 5000/.test(hold()?.text ?? '')], ['graphql', true]);
writeFileSync(B.budgetFile(), '{}');
t('AC4 no figure read since the reset: nothing held', hold(), null);
writeFileSync(B.budgetFile(), '{ not json');
t('AC4 a budget file that does not read: nothing held', hold(), null);
budget({ core: [0, S + 3600] });
profile({ 'github-mirror': 'off', 'github-budget-hold': 'on' });
t('AC4 the mirror off, so no figure: nothing held', hold(), null);
profile({ 'github-mirror': 'on', 'github-budget-hold': 'on' });
t('AC4 another token\'s figure is not this one\'s', H.budgetHold({ DESK_GH_IDENTITY: 'login u' }, { now: NOW }), null);
const checksOff = async () => (await H.health({ state: join(T, 'state'), slug: 'acme__widgets', now: NOW, env: { ...process.env, ...ENV, AUTOPILOT_HEALTH_CHECKS: 'off' } })).budgetHold;
t('AC2 health() with its checks off (AUTOPILOT_HEALTH_CHECKS=off) still holds while the row is on', (await checksOff())?.until, iso(S + 3600));
profile({ 'github-mirror': 'on' });
t('AC1 health() with its checks off and the row unset holds nothing', await checksOff(), null);
profile({ 'github-mirror': 'on', 'github-budget-hold': 'on' });

// ---- the pass's spawn gate ---------------------------------------------------------------------------
const snap = (tickets, more = {}) => ({
  tickets, budget: { raw: 'none', label: 'the batch budget' }, modelsBad: null, checkin: { ok: true },
  health: { stalls: [], holding: [], budgetHold: null }, pace: { bad: null, hold: false, line: 'pace: on pace' }, paceProbe: '',
  memory: { low: false, avail: 20, hold: 4, start: 8, dropTo: 1 }, lockQueue: null,
  spawnGrant: { may: true, key: 'autopilot-workers', perm: 'yes', queueBin: '/bin/queue.mjs' },
  maintHold: false, usageHold: null, probes: [], pacingRow: 'Usage pacing headroom (points)', ...more,
});
function eligibility(s) {
  let out = null;
  const lines = [];
  const handlers = {
    collides: () => false, finished: () => false, 'reboot-wait': () => null,
    report: (a) => lines.push(a.line), stall: (a) => lines.push(a.line), eligibility: (a) => { out = a; },
  };
  runSteps({ name: 'eligibility', snapshot: () => s, decide: decideEligibility, handlers, report: { failed: [] } });
  return { ...out, lines };
}
const tickets = { 'A-1': { key: 'A-1', state: 'triaged', open_questions: 0 }, 'A-2': { key: 'A-2', state: 'triaged', open_questions: 0, fix: { pr: 9 } } };
let e = eligibility(snap(tickets));
t('AC1 no hold: spawns go as today', [e.held, e.spawnHeld, e.spawnable.length], [null, null, 2]);
e = eligibility(snap(tickets, { health: { stalls: [], holding: [], budgetHold: h } }));
t('AC2 the hold holds every spawn on this computer, a fix try included, saying until when', [e.spawnHeld, e.spawnable.length], [h.text, 2]);
t('AC2 the report logs that it is holding until the reset', e.lines.some((l) => l.startsWith(`${h.text} (0 running carry on)`)), true);
t('a cloud session spends no token of this machine\'s, so it is not held', e.cloudHeld, null);
e = eligibility(snap(tickets, { health: { stalls: [], holding: [] } }));
t('AC4 a snapshot with no budget hold read spawns as today', e.spawnHeld, null);

// ---- AC3: a park on GitHub's limit waits its reset plus up to 2 minutes -----------------------------
const now = Date.parse('2026-12-01T08:00:00Z');
const RESET = '2026-12-01T09:00:00.000Z';
const q = 'gh pr view failed: GraphQL: API rate limit already exceeded for user ID 1.';
const at = (question, o) => Date.parse(transientTimer(question, now, { ghReset: () => RESET, ...o })?.cond.at ?? '');
t('AC3 the hold off: no jitter, so requeued at the reset, as today', [B.parkJitter('DS-1', false), at(q, { ghJitter: B.parkJitter('DS-1', false) })], [null, Date.parse(RESET)]);
const delays = ['DS-1', 'DS-2', 'DS-3', 'DS-4', 'DS-5'].map((k) => at(q, { ghJitter: B.parkJitter(k, true) }) - Date.parse(RESET));
t('AC3 the hold on: each ticket waits the reset plus 0 to 120 seconds', delays.every((d) => d >= 0 && d <= 120000), true);
t('AC3 the tickets held on one reset do not all go together', new Set(delays).size > 1, true);
t('AC3 a reset the question names gets the delay too', at('the GitHub API rate limit is used up; gh pr create failed. It resets at 2026-12-01T10:00:00Z', { ghJitter: () => 30000 }), Date.parse('2026-12-01T10:00:30Z'));
t('AC3 a Claude usage reset gets no GitHub delay', transientTimer('Claude usage limit reached; it resets at 2026-12-01T10:00:00Z', now, { ghJitter: () => 30000 })?.cond.at, '2026-12-01T10:00:00.000Z');
// A worker that writes the reset as its own clears-when (ask-or-take.md's `after <the reset time>`).
const own = { kind: 'after', at: RESET };
t('AC3 the hold on: a worker\'s own `after <reset>` waits the delay too', withGhJitter(own, q, () => 30000).at, '2026-12-01T09:00:30.000Z');
t('AC3 the hold off: a worker\'s own `after <reset>` as written', withGhJitter(own, q, B.parkJitter('DS-1', false)), own);
t('AC3 an `after` on a Claude usage park gets no GitHub delay', withGhJitter(own, 'Claude usage limit reached', () => 30000), own);
t('AC3 a clears-when that is not a time is left as it is', withGhJitter({ kind: 'run-completed', run: 7 }, q, () => 30000), { kind: 'run-completed', run: 7 });

// ---- the machine row ---------------------------------------------------------------------------------
const row = behaviourOf('github-budget-hold');
t('the hold is a machine row, off unless set on, and new, so the early channel trials it (DS-1463)', [row?.where, row?.default, row?.isNew], ['machine', 'off', true]);
t('the registry still reads', registryProblems(BEHAVIOURS), []);
profile({ 'github-budget-hold': 'maybe' });
t('a row that does not read is off', H.budgetHoldOn(), false);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
