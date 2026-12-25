// The macOS lane's shard jobs (.github/workflows/nightly-macos.yml), as `gh run view --json jobs` lists
// them: which timed out or failed, for the auto-release (maintenance.mjs) and the red-main alarm
// (tests/ci_main_red.mjs). Pure: it starts no process and imports nothing.

// The shard jobs' names: `macOS picked shard` in a run that tested a commit other than its head. Tests
// stand in for a desk older than a change to them with DESK_RELEASE_MACOS_SHARD.
export const MACOS_SHARD = process.env.DESK_RELEASE_MACOS_SHARD || '^macOS (picked )?shard';
const isShard = (j) => new RegExp(MACOS_SHARD).test(String(j?.name ?? ''));
const shardsOf = (jobs) => (Array.isArray(jobs) ? jobs : []).filter(isShard);
// A shard job cancelled at its timeout-minutes in nightly-macos.yml timed out; tests/test_ci_shards.mjs
// holds this to the workflow's.
export const MACOS_SHARD_TIMEOUT_MIN = 40;
// A shard job's name ends ` on <sha>`, the commit it tested; a run from before the lane picked its commit
// has none, and tested its head. A string, as maintenance.mjs's jq reads it too.
export const TESTED_SHA = ' on (?<s>[0-9a-f]{7,40})$';
const TESTED = new RegExp(TESTED_SHA);
// The commit a run's shards tested, as their names say it, else null.
export const testedSha = (jobs) => (Array.isArray(jobs) ? jobs : []).map((j) => TESTED.exec(String(j?.name ?? ''))?.groups.s).find(Boolean) ?? null;
const TIMED_OUT = `timed out at ${MACOS_SHARD_TIMEOUT_MIN} min`;

// The shard jobs of a finished macOS run that timed out or failed: [{name, why}], each name without
// its ` on <sha>`. A job is {name, conclusion, startedAt, completedAt}.
export function macosShardFaults(jobs) {
  return shardsOf(jobs).flatMap((j) => {
    const ran = (Date.parse(j.completedAt) - Date.parse(j.startedAt)) / 60e3;
    const name = String(j.name).replace(TESTED, '');
    if (j.conclusion === 'timed_out' || (j.conclusion === 'cancelled' && ran >= MACOS_SHARD_TIMEOUT_MIN)) return [{ name, why: TIMED_OUT }];
    return j.conclusion === 'failure' ? [{ name, why: 'failed' }] : [];
  });
}
export const timedOut = (fault) => fault.why === TIMED_OUT;

// Whether every shard passed but those that timed out, and at least one did.
export function onlyTimedOut(jobs) {
  const late = macosShardFaults(jobs).filter(timedOut).length;
  return late > 0 && late === shardsOf(jobs).filter((j) => j.conclusion !== 'success').length;
}
