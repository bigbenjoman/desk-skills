// Which suites a large tests/related.sh run takes where §4 Large related runs is `ci`: the
// always-run suites and the ones the branch changed, whatever their length; then those claiming a changed
// file directly, then the rest of the scope, shortest first in each group, each taken while the run's
// recorded seconds stay within the limit. The others are left for CI, which runs them before merge.
//   node tests/related_pick.mjs <suite_durations.json> <limit seconds> --suites <suite>... --changed <suite>... --direct <suite>...
// prints two lines, `run=` and `left=`, each the suites in the order --suites gives them.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ALWAYS } from './scope_sections.mjs';
import { readDurations } from './plan_shards.mjs';

// What a suite with no recorded seconds counts as: near the recorded suites' p90 (35 s).
const UNRECORDED_S = 30;

export function pickLarge({ suites, changed = [], direct = [], seconds = {}, limit }) {
  const cost = (s) => (Number.isFinite(seconds[s]) ? seconds[s] : UNRECORDED_S);
  const must = new Set([...ALWAYS, ...changed]);
  const near = new Set(direct);
  const run = new Set(suites.filter((s) => must.has(s)));
  let total = [...run].reduce((sum, s) => sum + cost(s), 0);
  const rank = (s) => (near.has(s) ? 0 : 1);
  for (const s of suites.filter((x) => !run.has(x)).sort((a, b) => rank(a) - rank(b) || cost(a) - cost(b))) {
    if (total + cost(s) > limit) continue;
    run.add(s);
    total += cost(s);
  }
  return { run: suites.filter((s) => run.has(s)), left: suites.filter((s) => !run.has(s)) };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, limit, ...rest] = process.argv.slice(2);
  const lists = { suites: [], changed: [], direct: [] };
  let into = null;
  for (const a of rest) {
    if (a.startsWith('--')) into = lists[a.slice(2)];
    else into?.push(a);
  }
  if (!Number.isFinite(Number(limit)) || !lists.suites.length) { console.error('usage: related_pick.mjs <durations> <limit> --suites <suite>... [--changed <suite>...] [--direct <suite>...]'); process.exit(2); }
  let seconds = {};
  try { seconds = readDurations(file); } catch { /* unreadable: every suite counts as unrecorded */ }
  const { run, left } = pickLarge({ ...lists, seconds, limit: Number(limit) });
  console.log(`run=${run.join(' ')}\nleft=${left.join(' ')}`);
}
