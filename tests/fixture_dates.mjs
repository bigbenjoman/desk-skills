// Fixed future timestamps in suites that read the real clock (DS-1519): the static stage's `dates`
// check (tests/static_checks.mjs) and the daily fixture-expiry issue (tests/ci_main_red.mjs
// fixture-dates, run by .github/workflows/ci-main-red.yml's schedule).
//
// A suite (tests/test_*) that calls Date.now() or new Date() with no argument and holds an ISO date
// and time (YYYY-MM-DDTHH:MM, a zone or none, none read as UTC) still to come passes until that moment,
// then fails on main for every pull request at once: a block on the real clock that shares a fixture's
// fixed expiry. Each such timestamp fails the check unless it is at least FAR_MS ahead or its line
// carries `fixture-date-ok: <reason>` (in any comment form): the reason says why no block reads it on
// the real clock. A fix dates the block's fixture from its own clock, or has it read the file's fixed
// NOW so the file no longer reads the real clock. A date with no time is not read: in the suites it is
// a calendar day or a day in a message, not a moment a block waits on.
//
// What the check allows still goes off: a reasoned timestamp when it comes, a far one when it comes
// within FAR_MS and the check fails it on main. expiring() names each within SOON_MS of that, for the
// daily issue, so it is moved before then.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const DAY_MS = 86_400_000;
export const FAR_MS = Math.round(5 * 365.25 * DAY_MS);
export const SOON_MS = 30 * DAY_MS;
const REAL_CLOCK = /\bDate\.now\(\)|\bnew Date\(\s*\)/;
const ISO = /\b\d{4}-[01]\d-[0-3]\dT[0-2]\d:[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-][0-2]\d:?[0-5]\d)?/g;
const REASON = /fixture-date-ok:\s*\S/;

// A timestamp's moment, with no zone read as UTC and +hhmm as +hh:mm; NaN when it is no date.
const moment = (ts) => Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(ts) ? ts.replace(/([+-]\d\d)(\d\d)$/, '$1:$2') : `${ts}Z`);
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// The suites under root, as repo paths.
export const suiteFiles = (root) => readdirSync(join(root, 'tests')).filter((f) => /^test_.+\.(c?m?js|sh|py)$/.test(f)).sort().map((f) => `tests/${f}`);

// Each timestamp still to come at `now` in a suite that reads the real clock:
// [{ file, line, ts, ms, reasoned }], in file and line order.
export function futureStamps(root, now, files = suiteFiles(root)) {
  const out = [];
  for (const file of files) {
    const text = readFileSync(join(root, file), 'utf8');
    if (!REAL_CLOCK.test(text)) continue;
    text.split('\n').forEach((l, i) => {
      for (const [ts] of l.matchAll(ISO)) {
        const ms = moment(ts);
        if (ms > now) out.push({ file, line: i + 1, ts, ms, reasoned: REASON.test(l) });
      }
    });
  }
  return out;
}

// The check's problem lines: each unreasoned timestamp less than FAR_MS ahead.
export const datesProblems = (stamps, now) => stamps.filter((s) => !s.reasoned && s.ms - now < FAR_MS)
  .map((s) => `${s.file}:${s.line}: ${s.ts} is ${Math.ceil((s.ms - now) / DAY_MS)} days ahead, and the file reads the real clock (Date.now() or new Date()): the day it passes, a block on that clock that shares it fails on main`);

// What the check allows that goes off within SOON_MS: [{ file, line, ts, at, what }], `at` the day.
export function expiring(stamps, now) {
  const out = [];
  for (const s of stamps) {
    if (s.reasoned && s.ms - now <= SOON_MS) out.push({ ...s, at: day(s.ms), what: `comes on ${day(s.ms)}; its line says why no block reads it on the real clock` });
    else if (!s.reasoned && s.ms - now >= FAR_MS && s.ms - FAR_MS - now <= SOON_MS) out.push({ ...s, at: day(s.ms - FAR_MS), what: `comes within five years on ${day(s.ms - FAR_MS)}, and the dates check fails it from then` });
  }
  return out;
}

export const datesCheck = (root, now = Date.now()) => datesProblems(futureStamps(root, now), now);
