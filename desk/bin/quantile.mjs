// The 95% Wilson interval of k in n.  -> [lo, hi], or null for n = 0.
export function wilson(k, n, z = 1.96) {
  if (!n) return null;
  const p = k / n, d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

// The mean of xs, or null when there are none.
export const mean = (xs) => (xs.length ? xs.reduce((n, x) => n + x, 0) / xs.length : null);

// The q-quantile of the finite numbers in xs, or null when there are none. Linear interpolation
// between closest ranks, so the median of an even count is the mean of the two. Imports nothing, so
// tests/plan_shards.mjs can use it from a scratch copy of the test runner.
export function quantile(xs, q) {
  const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const pos = (v.length - 1) * q;
  const lo = Math.floor(pos);
  return v[lo] + (v[Math.min(lo + 1, v.length - 1)] - v[lo]) * (pos - lo);
}
