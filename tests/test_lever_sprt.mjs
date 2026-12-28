// suite: lever sprt (the levers stop rule: a sequential likelihood-ratio test per signal, simulated)
// layer: L1
// covers: desk/bin/lever-sprt.mjs
// Seeded simulations of the stop rule over whole trials, each signal checked after every ticket on the
// lever's arm, so the same seed holds the same share of trials every run.
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const T = scratch('lever-sprt-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'none.md') });
mkdirSync(join(T, 'home'), { recursive: true });

const { BOUNDARY, NEAR_ZERO_HOLD, rateLlr, binomialLlr, sequentialTest, binomialTest, bandTest, breakEven } = await import('../desk/bin/lever-sprt.mjs');
const { guardTest, guardrailEstimates, bandSignals, stopBoundary, acceptanceOf, GUARDS } = await import('../desk/bin/levers-evaluate.mjs');
const { GUARDRAILS, REGISTRY, SHADOW_MISSES } = await import('../desk/bin/lever-registry.mjs');
const { seededRandom } = await import('../desk/bin/seeded-random.mjs');

const TRIALS = 1000;
const PER_ARM = 150;
const DAY = 86_400_000;
const START = Date.parse('2026-10-01T00:00:00.000Z');

// A Poisson draw, and a gamma one (Marsaglia and Tsang) for the overdispersed counts' mixing.
const poisson = (random, mean) => { const l = Math.exp(-mean); let k = 0; let p = random(); while (p > l) { k += 1; p *= random(); } return k; };
function gamma(random, shape) {
  if (shape < 1) return gamma(random, shape + 1) * random() ** (1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x;
    let v;
    do { const u1 = random(); const u2 = random(); x = Math.sqrt(-2 * Math.log(u1 || 1e-12)) * Math.cos(2 * Math.PI * u2); v = 1 + c * x; } while (v <= 0);
    v = v ** 3;
    const u = random();
    if (Math.log(u || 1e-12) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}
// Counts with mean `mean`, Poisson, or with `shape` gamma-Poisson (variance mean + mean^2 / shape).
const count = (random, mean, shape = null) => poisson(random, shape ? mean * gamma(random, shape) / shape : mean);

// One trial's tickets: each drawn on or off with even odds, an outcome a day apart, until both arms hold
// `perArm`; `make(on, random)` gives each ticket's figures.
function trial(random, make, perArm = PER_ARM) {
  const rows = [];
  const n = { on: 0, off: 0 };
  let i = 0;
  while (n.on < perArm || n.off < perArm) {
    let on = random() < 0.5;
    if (n[on ? 'on' : 'off'] >= perArm) on = !on;
    n[on ? 'on' : 'off'] += 1;
    i += 1;
    rows.push({ key: `T-${i}`, on, admitted_at: new Date(START + i * DAY).toISOString(), merged_at: new Date(START + (i + 0.5) * DAY).toISOString(), ...make(on, random) });
  }
  return rows;
}
// Every shared guardrail's figures for a ticket, the same on either arm; `shape` makes the counts overdispersed.
const identical = (shape = null) => (on, random) => ({
  merged_at_ok: random() < 0.85, fix_tries: count(random, 0.8, shape), parks_by_class: {}, ci_reds: count(random, 0.6, shape),
  review_p0_p1: count(random, 1.2, shape), post_merge: count(random, 0.05, shape), parked_hours: count(random, 2, shape),
});
const SHARED = Object.keys(GUARDRAILS);
// The tickets with their acceptance as the guardrail reads it, every one old enough to be scored: an
// unaccepted one has no merge.
const LATER = START + 1000 * DAY;
const accepted = (rows) => rows.map((r) => (r.merged_at_ok ? r : { ...r, merged_at: null, outcome_at: r.merged_at })).map((r) => ({ ...r, acceptance: acceptanceOf(r, LATER) }));
// The share of `trials` in which any of `names` crossed, and the tests' largest dispersion.
function holdShare(seed, make, names = SHARED) {
  const random = seededRandom(seed);
  let held = 0;
  let phi = 1;
  const by = {};
  for (let k = 0; k < TRIALS; k++) {
    const rows = accepted(trial(random, make));
    const boundary = stopBoundary(rows, { names }).shared;
    const tests = names.map((name) => guardTest(rows, name, boundary));
    if (tests.some((x) => x.crossed)) held += 1;
    tests.forEach((x, i) => { if (x.crossed) by[names[i]] = (by[names[i]] ?? 0) + 1; });
    for (const x of tests) phi = Math.max(phi, x.dispersion ?? 1);
  }
  console.log(`     by signal: ${JSON.stringify(by)}`);
  return { share: held / TRIALS, phi };
}

// ---- the pieces --------------------------------------------------------------------------------------------
t('the boundary is log(1/0.05)', Math.round(BOUNDARY * 1000) / 1000, 2.996);
t('equal arms with no count carry no evidence', rateLlr({ kOn: 0, nOn: 10, kOff: 0, nOff: 10 }, 1.25), 0);
t('a count all on the lever arm is evidence of harm', rateLlr({ kOn: 20, nOn: 10, kOff: 0, nOff: 10 }, 1.25) > 0, true);
t('a count split evenly is evidence against harm', rateLlr({ kOn: 10, nOn: 10, kOff: 10, nOff: 10 }, 1.25) < 0, true);
t('a binomial ratio at its own alternative is positive', binomialLlr(4, 10, 0.05, 0.2) > 0, true);
t('break-even: 1 plus the saving over the cost of a non-converged ticket times the rate', breakEven({ saving: 6, ncCost: 30, ncRate: 0.1 }), 3);
t('break-even: no saving has none', breakEven({ saving: -1, ncCost: 30, ncRate: 0.1 }), null);
{
  const rows = [{ key: 'A', on: true, merged_at: '2026-10-02', v: 3 }, { key: 'B', on: false, merged_at: '2026-10-01', v: 0 }, { key: 'C', on: true, merged_at: '2026-10-03', v: 4 }];
  const x = sequentialTest(rows, { value: (r) => r.v, ratio: 1.25 });
  t('a test is checked after every ticket, in outcome order', [x.checks, x.n], [3, { on: 2, off: 1 }]);
  // An off-arm ticket with no count raises the statistic, so a crossing on it is seen there.
  const quiet = [{ key: 'A', on: true, merged_at: '2026-10-01', v: 20 }, ...Array.from({ length: 12 }, (_, i) => ({ key: `O${i}`, on: false, merged_at: `2026-10-${String(i + 2).padStart(2, '0')}`, v: 0 }))];
  const q = sequentialTest(quiet, { value: (r) => r.v, ratio: 1.25, overdispersion: false });
  t('an off-arm ticket can cross the boundary, and the test names it', [q.crossed, q.at?.startsWith('O')], [true, true]);
}
{
  // A control of 120 tickets with none non-converged has a rate near zero; once crossed, a test stays
  // crossed at the figures it crossed on, whatever comes after.
  const at = (day) => new Date(START + day * DAY).toISOString();
  const rows = [
    ...Array.from({ length: 120 }, (_, i) => ({ key: `O${i}`, on: false, merged_at: at(i / 10), v: 0 })),
    ...[0, 1, 0, 1, 0, 1].map((v, i) => ({ key: `H${i}`, on: true, merged_at: at(20 + i), v })),
    ...Array.from({ length: 6 }, (_, i) => ({ key: `L${i}`, on: false, merged_at: at(30 + i), v: 1 })),
  ];
  const x = bandTest(rows, { value: (r) => r.v, ratio: 3 });
  t('AC4 in a band whose control rate is near zero, the lever arm holds at its second non-converged ticket', [x.crossed, x.rule, x.at, x.statistic, x.boundary], [true, 'count', 'H3', 2, NEAR_ZERO_HOLD]);
  // A control of a handful with none yet is not near zero: two on the lever arm are not enough.
  const few = bandTest([{ key: 'O', on: false, merged_at: at(0), v: 0 }, ...rows.filter((r) => r.on)], { value: (r) => r.v, ratio: 3 });
  t('a control with too few tickets to read its rate as near zero is tested sequentially', [few.crossed, few.rule], [false, 'sprt']);
  // At the quality-risk ramp's 0.25 share, two lever-arm non-converged tickets before the control's first
  // happen 0.25 x 0.25 = 6.25% of the time on identical arms, over ALPHA: a control of three times the
  // arm is not near zero against it, and the band stays on the sequential test.
  const ramp = bandTest([...Array.from({ length: 60 }, (_, i) => ({ key: `R${i}`, on: false, merged_at: at(i / 3), v: 0 })),
    ...Array.from({ length: 20 }, (_, i) => ({ key: `Q${i}`, on: true, merged_at: at(i + 0.5), v: i === 9 || i === 19 ? 1 : 0 }))], { value: (r) => r.v, ratio: 3 });
  t('AC4 at a 0.25 share, two lever-arm non-converged tickets against none are not yet a hold', [ramp.rule, ramp.crossed], ['sprt', false]);
}
{
  const rows = [{ key: 'A', on: true, merged_at: '2026-10-02', k: 1, n: 1 }, { key: 'B', on: true, merged_at: '2026-10-03', k: 2, n: 3 }, { key: 'C', on: false, merged_at: '2026-10-01', k: 5, n: 5 }];
  const x = binomialTest(rows, { k: (r) => r.k, n: (r) => r.n, p0: 0.05, p1: 0.2 });
  t('a binomial test reads only the lever arm', [x.checks, Math.round(x.statistic * 1000) / 1000], [2, Math.round(binomialLlr(3, 4, 0.05, 0.2) * 1000) / 1000]);
}

// ---- DS-2031: acceptance's test reads the tickets its estimate does -----------------------------------------
for (const slow of [true, false]) {
  // 40 tickets an arm: one arm's all merged on day 2, the other's (`slow`) on day 9 or still open. Beside
  // them, 40 more on it admitted 6 days ago, which are pending whether they merged or not.
  const now = START + 60 * DAY;
  const mk = (on, i, admitted, days) => ({ key: `${on ? 'N' : 'F'}${i}`, on, slug: 'a', state: 'running', admitted_at: new Date(admitted).toISOString(), merged_at: days == null ? null : new Date(admitted + days * DAY).toISOString() });
  const old = Array.from({ length: 40 }, (_, i) => [mk(slow, i, START + i * DAY, i % 2 ? 9 : null), mk(!slow, i, START + i * DAY, 2)]).flat();
  const young = Array.from({ length: 40 }, (_, i) => mk(slow, 100 + i, now - 6 * DAY, i % 2 ? 1 : null));
  const scored = (rows) => rows.map((r) => ({ ...r, acceptance: acceptanceOf(r, now) }));
  const b = stopBoundary(old, { names: ['acceptance'] }).shared;
  const x = guardTest(scored([...old, ...young]), 'acceptance', b);
  const [g] = guardrailEstimates(scored([...old, ...young]), { seed: 's', minN: 30, names: ['acceptance'] });
  const arm = slow ? 'on' : 'off';
  t(`DS-2031 AC5 the test and the estimate read the same 40 scored tickets an arm, the late ones on the ${arm} arm`,
    [x.n, g.tickets[arm], g.tickets[slow ? 'off' : 'on'], g.est, g.sprt.checks, g.sprt.crossed],
    [{ on: 40, off: 40 }, { accepted: 0, not_accepted: 40, pending: 40, failures: 0 }, { accepted: 40, not_accepted: 0, pending: 0, failures: 0 }, slow ? -1 : 1, 80, slow]);
  t(`DS-2031 AC5 so the pending tickets move nothing (${arm} arm)`, guardTest(scored(old), 'acceptance', b), x);
  // Tickets are read in admission order: a late merge does not move its ticket behind younger ones.
  const swapped = old.map((r) => (r.merged_at && r.on === slow ? { ...r, merged_at: new Date(now - DAY).toISOString() } : r));
  t(`DS-2031 AC5 when a late ticket merged changes nothing (${arm} arm)`, guardTest(scored(swapped), 'acceptance', b), x);
}

// ---- AC1 and AC3: identical arms -------------------------------------------------------------------------
const ac1 = holdShare(1453, identical());
console.log(`     identical arms, Poisson counts: ${(ac1.share * 100).toFixed(1)}% of ${TRIALS} trials held`);
t('AC1 with identical arms, checked after every ticket, no more than 5% of 1,000 trials hold', ac1.share <= 0.05, true);
const ac3 = holdShare(14530, identical(0.5));
console.log(`     identical arms, overdispersed counts: ${(ac3.share * 100).toFixed(1)}% held, dispersion up to ${ac3.phi.toFixed(2)}`);
t('AC3 with overdispersed counts the correction is applied', ac3.phi > 1.5, true);
t('AC3 and the identical-arms hold rate stays within AC1\'s bound', ac3.share <= 0.05, true);
{
  // Without the correction the same counts hold far more often: the correction is what keeps them in.
  const random = seededRandom(14531);
  let held = 0;
  for (let k = 0; k < 200; k++) {
    const rows = trial(random, identical(0.5));
    if (sequentialTest(rows, { value: (r) => r.review_p0_p1, ratio: GUARDS['review-p0-p1'].margin, overdispersion: false }).crossed) held += 1;
  }
  console.log(`     the same counts without the correction: ${(held / 2).toFixed(1)}% of 200 trials held on one signal`);
  t('AC3 without the correction overdispersed counts hold more often than 5%', held / 200 > 0.05, true);
}
{
  // The worker model lever weighed whole, its six guardrails and each band together, on identical arms.
  const lever = REGISTRY['worker-model'];
  const random = seededRandom(14532);
  let held = 0;
  for (let k = 0; k < TRIALS; k++) {
    const rows = accepted(trial(random, (on, rnd) => ({ ...identical()(on, rnd), size: rnd() < 0.5 ? 'XS' : 'S', model_tries: rnd() < 0.1 ? 3 : 0 })));
    const b = stopBoundary(rows, { lever });
    if (SHARED.some((name) => guardTest(rows, name, b.shared).crossed) || bandSignals(rows, b.own).some((s) => s.sprt.crossed)) held += 1;
  }
  console.log(`     the worker model lever whole, identical arms: ${(held / TRIALS * 100).toFixed(1)}% of ${TRIALS} trials held`);
  t('AC1 the worker model lever weighed on all its signals together, identical arms: no more than 5% of 1,000 trials hold', held / TRIALS <= 0.05, true);
}
{
  // The finder model lever weighed whole: five shared guardrails and its shadow sample, missing confirmed
  // findings at the null share on both arms.
  const lever = REGISTRY['finder-model'];
  const { shadowSignal } = await import('../desk/bin/levers-evaluate.mjs');
  const random = seededRandom(14533);
  let held = 0;
  for (let k = 0; k < TRIALS; k++) {
    const rows = accepted(trial(random, (on, rnd) => {
      const confirmed = poisson(rnd, 1);
      let missed = 0;
      for (let j = 0; j < confirmed; j++) if (rnd() < SHADOW_MISSES.p0) missed += 1;
      return { ...identical()(on, rnd), shadow_confirmed: confirmed, shadow_missed: missed };
    }));
    const b = stopBoundary(rows, { lever });
    if (SHARED.filter((name) => name !== 'review-p0-p1').some((name) => guardTest(rows, name, b.shared).crossed) || shadowSignal(rows, b.own).sprt?.crossed) held += 1;
  }
  console.log(`     the finder model lever whole, identical arms: ${(held / TRIALS * 100).toFixed(1)}% of ${TRIALS} trials held`);
  t('AC1 the finder model lever weighed on all its signals together, identical arms: no more than 5% of 1,000 trials hold', held / TRIALS <= 0.05, true);
}

// ---- AC2: the smallest band at its break-even multiplier -------------------------------------------------
// The share of 1,000 trials of band XS, at control non-convergence rate `p0` (a converged ticket costing
// `cost`, a non-converged one `ncCost`) and a routed arm costing `routed`, running at the band's
// break-even multiplier (`identical` runs it at the control's rate), that hold by 40 routed tickets, tested
// as the worker model lever's band is.
function breakEvenShare(seed, { p0, cost, ncCost, routed, identical: same = false }) {
  const m = breakEven({ saving: (1 - p0) * cost + p0 * ncCost - routed, ncCost, ncRate: p0 });
  const random = seededRandom(seed);
  let held = 0;
  for (let k = 0; k < TRIALS; k++) {
    const rows = trial(random, (on, rnd) => {
      const nc = rnd() < (on && !same ? p0 * m : p0);
      return { size: 'XS', cost: on ? routed : nc ? ncCost : cost, model_tries: nc ? 3 : 0, parks_by_class: {} };
    }, 40);
    if (bandSignals(rows, stopBoundary(rows, { lever: REGISTRY['worker-model'] }).own).some((s) => s.sprt.crossed)) held += 1;
  }
  console.log(`     band XS, control rate ${p0}, ${same ? 'routed at the same rate' : `at its break-even multiplier ${m.toFixed(2)}`}: ${(held / TRIALS * 100).toFixed(1)}% of ${TRIALS} trials held by 40 routed tickets`);
  return held / TRIALS;
}
// The smallest band, XS: a control ticket costs 5, a non-converged one 15, at a rate of 0.02; the routed
// arm's cost 2. Its break-even multiplier is 1 + 3.2 / (15 * 0.02), about 11.7.
const XS = { p0: 0.02, cost: 5, ncCost: 15, routed: 2 };
t('AC2 at the smallest band\'s break-even multiplier, at least 80% of 1,000 trials hold by 40 routed tickets', breakEvenShare(1454, XS) >= 0.8, true);
t('and with the routed arm at the control\'s rate, no more than 5% hold', breakEvenShare(1455, { ...XS, identical: true }) <= 0.05, true);
// A band whose control rate is higher has a smaller multiplier and less power by 40 routed tickets; its
// identical arms still hold no more than 5%.
const MID = { p0: 0.1, cost: 10, ncCost: 30, routed: 4 };
breakEvenShare(1456, MID);
t('a band at a control rate of 0.1 with identical arms holds no more than 5%', breakEvenShare(1457, { ...MID, identical: true }) <= 0.05, true);

process.exit(fails ? 1 : 0);
