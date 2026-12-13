// What the deadlines section reads from config and writes to its logs, kept out of pass.mjs so the
// decision code (pass/deadlines.mjs) stays pure. Each takes the pass's env module (E) and state
// directory by their pass.mjs names.
import { revertFirstMode } from '../revert-first.mjs';
import {
  handoffRequeueOn,
  runAwareMode,
} from './deadlines.mjs';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

const appendLine = (file, entry) => { try { appendFileSync(file, `${JSON.stringify(entry)}\n`); } catch { /* unwritable: its line is still said */ } };

// The deadlines section's config rows, each read as its own parser reads it, with its log writers:
// config §3b "Requeue an unstarted handoff" (unset is off); "Restart a hung worker", off, shadow or
// on (unset is shadow), logged to this batch's stall-restart.jsonl; and "Progress clock pauses for
// test runs", off, shadow or on (unset is off), logged to the repo-wide progress-run-aware.jsonl.
export function deadlineConfig(E, state) {
  const read = (id, parse, dflt) => { try { return parse(E.configValue(id)); } catch { return dflt; } };
  const repoState = E.repoStateOf(state);
  const runAware = read('progress-run-aware', runAwareMode, 'off');
  return {
    handoffRequeue: read('handoff-requeue', handoffRequeueOn, false),
    stallRestart: read('stall-restart', revertFirstMode, 'shadow'),
    runAware,
    logRestart: (entry) => appendLine(join(state, 'stall-restart.jsonl'), entry),
    logRunAware: (entry) => appendLine(join(repoState, 'progress-run-aware.jsonl'), entry),
    // closedRunsOf below at this row's mode.
    closedRuns: (tickets, testRuns) => closedRunsOf(tickets, runAware, testRuns),
  };
}

// The test run records closed since the oldest open run pause in `tickets` began, so a pause ends at
// its runs' close; none with the run-aware row off, no pause open, or the records unread.
export function closedRunsOf(tickets, mode, testRuns) {
  if (mode === 'off') return [];
  const since = Math.min(...Object.values(tickets ?? {}).map((t) => Date.parse(t?.run_pause?.since)).filter(Number.isFinite));
  if (!Number.isFinite(since)) return [];
  try { return testRuns.closedRuns({ since }); } catch { return []; }
}
