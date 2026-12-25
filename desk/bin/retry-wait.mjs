// The waits between reads of a subscription that could not be read, and whether one still runs, for the
// hold kept on an OpenCode Go subscription (go-usage.mjs) and the supervisor's check on it
// (capacity-check.mjs).
const RETRY_MIN_MS = 60_000;
const RETRY_MAX_MS = 15 * 60_000;
// A clock this far behind the time a wait was set has been moved back, so the wait no longer means anything.
const CLOCK_SLACK_MS = 60_000;

// The wait after `tries` failed reads in a row: 1 minute, doubling to 15, up to a fifth shorter at random.
export const retryWait = (tries, random = Math.random) => Math.round(Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(Math.max(tries, 1) - 1, 10)) * (1 - random() / 5));

// Whether a wait set at `since` until `until` (both ISO) still runs. One with either time unreadable does not.
export function stillWaiting(since, until, now = Date.now()) {
  const from = Date.parse(since ?? ''), to = Date.parse(until ?? '');
  return now < to && now >= from - CLOCK_SLACK_MS;
}
