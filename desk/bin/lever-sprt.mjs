// The levers evaluation's stop rule: a sequential likelihood-ratio test per signal, checked after every
// ticket on the lever's arm whose outcome is in, in the order the outcomes came in. A signal's statistic is
// the log likelihood ratio of its alternative (the lever's arm worse by the signal's margin) against no
// difference, and the lever holds for harm once it reaches its boundary, log(k / ALPHA) for a family of k
// signals: Ville's inequality bounds the chance any of the family ever reaches it, on a trial whose arms
// are identical, by ALPHA, however often it is checked. A trial weighed on two families (the shared
// guardrails and a lever's own signals, levers-evaluate.mjs stopBoundary) is bounded by ALPHA for each.
//
// A count per ticket is tested on its total split between the arms by their ticket counts (conditional
// binomial), the statistic divided by the counts' Pearson dispersion about each arm's mean where that
// is over 1 (quasi-likelihood), so overdispersed counts do not read as harm. A share (a shadow sample's
// missed findings) is a plain binomial test.
//
//   import { ALPHA, BOUNDARY, NEAR_ZERO_HOLD, boundaryOf, rateLlr, binomialLlr, sequentialTest, binomialTest, bandTest, breakEven } from './lever-sprt.mjs'

export const ALPHA = 0.05;
// The boundary each of a family of `k` signals is tested against, so its chance of a false hold is ALPHA.
export const boundaryOf = (k = 1) => Math.log(Math.max(1, k) / ALPHA);
export const BOUNDARY = boundaryOf(1);
// A band whose control has no non-converged ticket holds at the lever arm's this many-th.
export const NEAR_ZERO_HOLD = 2;

// The log likelihood ratio of the lever arm's rate at `ratio` times the off arm's against an equal rate,
// for `kOn` and `kOff` counted over `nOn` and `nOff` tickets. 0 with no count or no ticket on an arm.
export function rateLlr({ kOn, nOn, kOff, nOff }, ratio) {
  if (!(nOn > 0 && nOff > 0) || !(ratio > 0) || !(kOn + kOff > 0)) return 0;
  const p0 = nOn / (nOn + nOff);
  const p1 = (ratio * nOn) / (ratio * nOn + nOff);
  return kOn * Math.log(p1 / p0) + kOff * Math.log((1 - p1) / (1 - p0));
}

// The log likelihood ratio of `k` in `n` at share `p1` against share `p0`.
export function binomialLlr(k, n, p0, p1) {
  if (!(n > 0)) return 0;
  return k * Math.log(p1 / p0) + (n - k) * Math.log((1 - p1) / (1 - p0));
}

// The Pearson dispersion of the per-ticket counts about each arm's mean, never under 1.
export function dispersion(s) {
  const df = s.nOn + s.nOff - 2;
  let chi = 0;
  for (const [k, n, q] of [[s.kOn, s.nOn, s.qOn], [s.kOff, s.nOff, s.qOff]]) if (n > 0 && k > 0) chi += (q * n) / k - k;
  return df > 0 ? Math.max(1, chi / df) : 1;
}

const timeOf = (r) => {
  const t = Date.parse(r.merged_at ?? r.outcome_at ?? r.admitted_at ?? '');
  return Number.isFinite(t) ? t : Infinity;
};

// Walks the rows `value(row)` gives a figure for (null skips one) in outcome order, adding each to the
// per-arm sums and checking after each lever-arm row and once at the end: `check(sums)` ->
// { statistic, boundary, rule? }. The first check that reaches its boundary crosses, and the test keeps
// that check's figures; otherwise it reads the last check's.
//   -> { statistic, boundary, crossed, at, rule, checks, dispersion, n } (statistic null with no rows)
function walk(rows, value, check) {
  const xs = rows.map((r, i) => ({ r, i, v: value(r), t: timeOf(r) })).filter((x) => x.v != null && Number.isFinite(x.v))
    .sort((a, b) => a.t - b.t || a.i - b.i);
  const s = { kOn: 0, nOn: 0, qOn: 0, kOff: 0, nOff: 0, qOff: 0 };
  let last = null;
  let crossed = null;
  let checks = 0;
  xs.forEach((x, j) => {
    if (x.r.on) { s.kOn += x.v; s.nOn += 1; s.qOn += x.v * x.v; } else { s.kOff += x.v; s.nOff += 1; s.qOff += x.v * x.v; }
    if (!x.r.on && j < xs.length - 1) return;
    checks += 1;
    last = { rule: 'sprt', ...check(s, x.r), dispersion: dispersion(s) };
    if (!crossed && last.statistic != null && last.statistic >= last.boundary) crossed = { ...last, at: x.r.key ?? null };
  });
  const at = crossed ?? last;
  return {
    statistic: at ? at.statistic : null, boundary: at ? at.boundary : BOUNDARY, crossed: !!crossed, at: crossed?.at ?? null,
    rule: at?.rule ?? 'sprt', checks, dispersion: at ? at.dispersion : null, n: { on: s.nOn, off: s.nOff },
  };
}

// The sequential test of a count per ticket (`value(row)`, null where not recorded) on rows carrying `on`:
// the lever arm's rate at `ratio` times the off arm's (a number, or a function of the sums so far) against
// an equal rate, divided by the dispersion unless `overdispersion` is false.
export function sequentialTest(rows, { value, ratio, overdispersion = true, boundary = BOUNDARY }) {
  return walk(rows, value, (s) => {
    const x = typeof ratio === 'function' ? ratio(s) : ratio;
    return { statistic: rateLlr(s, x) / (overdispersion ? dispersion(s) : 1), boundary };
  });
}

// The sequential binomial test of a share on the lever arm's rows: `k(row)` of `n(row)` (a row with
// either not a number has none) at `p1` against `p0`.
export function binomialTest(rows, { k, n, p0, p1, boundary = BOUNDARY }) {
  const on = rows.filter((r) => r.on && Number.isFinite(k(r)) && Number.isFinite(n(r)));
  let K = 0;
  let N = 0;
  return walk(on, () => 0, (s, r) => { K += k(r); N += n(r); return { statistic: binomialLlr(K, N, p0, p1), boundary }; });
}

// The chance of `NEAR_ZERO_HOLD` or more in `n` at share `p`.
const atLeastHold = (n, p) => {
  let below = 0;
  for (let k = 0; k < NEAR_ZERO_HOLD; k++) below += binomialCoefficient(n, k) * p ** k * (1 - p) ** (n - k);
  return Math.max(0, 1 - below);
};
const binomialCoefficient = (n, k) => { let c = 1; for (let i = 0; i < k; i++) c = (c * (n - i)) / (i + 1); return c; };
// Whether the off arm's non-convergence rate is near zero: it has none, in enough tickets that even its
// rule-of-three upper bound (3 / n) would give the lever arm NEAR_ZERO_HOLD with under `alpha` chance.
export const nearZero = (s, alpha = ALPHA) => s.kOff === 0 && s.nOff > 0 && atLeastHold(s.nOn, Math.min(1, 3 / s.nOff)) < alpha;

// One band's non-convergence (`value(row)` 1 or 0): while the off arm's rate is near zero the lever arm
// holds at its NEAR_ZERO_HOLD-th (rule `count`, the statistic its count); otherwise the sequential test of
// the lever arm's rate at `ratio` times the off arm's (rule `sprt`). `boundary` is log(1 / alpha).
export function bandTest(rows, { value, ratio, boundary = BOUNDARY }) {
  const alpha = Math.exp(-boundary);
  return walk(rows, value, (s) => (nearZero(s, alpha)
    ? { rule: 'count', statistic: s.kOn, boundary: NEAR_ZERO_HOLD }
    : { rule: 'sprt', statistic: rateLlr(s, ratio), boundary }));
}

// The error multiplier at which a band's saving is spent: 1 plus the lever arm's saving per ticket over
// the off arm's cost of a non-converged ticket, as a multiple of the off arm's non-convergence rate. Null
// with no saving, or no non-converged off-arm ticket to cost.
export function breakEven({ saving, ncCost, ncRate }) {
  if (!(saving > 0) || !(ncCost > 0) || !(ncRate > 0)) return null;
  return 1 + saving / (ncCost * ncRate);
}
