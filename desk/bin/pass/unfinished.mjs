// What a pass leaves that only another pass finishes, though nothing a supervisor reads changes as it falls
// due: the verdict's `unfinished` and `next_at`. While the first is true the supervisor never skips the
// batch's next pass as unchanged (supervisor.mjs unchangedSig).
import { waitingOnRead } from '../batch-state.mjs';
import {
  anyRunning,
  movedSince,
} from '../check-build.mjs';
import { RERUN_COOLDOWN_S } from '../fix-tries.mjs';
import {
  shadowItems,
  shadowsRunning,
} from '../shadow-review.mjs';
import { promisesPass } from './report.mjs';

// The driver's rerun record for PR n at head (`of`), as undraftCall and fixCall read it: the reruns tried per
// check and those GitHub accepted, whether its second rerun was skipped (second-rerun.mjs), the runs the
// pass cancelled for a check stuck pending, and whether the last rerun has had its cooldown. `cooling` says
// whether any asked for is still in it, which ends by the clock alone. `lines(file)` reads a file of the
// driver's. `withHistory` is PR status `s` with what desk-q reads of it without a network call, beyond
// GitHub's own: the reruns tried per check at its head and when the last was made, the checks whose second
// rerun was skipped there, and when the head or a check result last changed, kept from the last read
// (`was`) while neither has.
export function rerunRecords(lines) {
  let waits = false;
  const count = (file, name) => lines(file).filter((l) => l === name).length;
  const cooledDown = (n) => {
    const over = Date.now() / 1000 - (Number(lines(`cooldown-${n}`)[0]) || 0) >= RERUN_COOLDOWN_S;
    if (!over) waits = true;
    return over;
  };
  return {
    cooling: () => waits,
    of: (n, head) => ({
      reruns: (name) => count(`reruns-${n}-${head}`, name),
      rerunsOk: (name) => count(`reruns-ok-${n}-${head}`, name),
      rerunSkipped: (name) => count(`rerun-skips-${n}-${head}`, name) > 0,
      cancels: (name) => count(`cancels-${n}-${head}`, name),
      cooledDown: cooledDown(n),
    }),
    withHistory(s, was) {
      const seen = (x) => JSON.stringify([x?.head ?? null, (x?.checks ?? []).map((c) => [c.name, c.status, c.conclusion]).sort()]);
      const reruns = {};
      if (s.head) for (const l of lines(`reruns-${s.pr}-${s.head}`)) if (l) reruns[l] = (reruns[l] ?? 0) + 1;
      const last = Number(lines(`cooldown-${s.pr}`)[0]) || 0;
      const kept = was?.pr === s.pr && was.changed_at && seen(was) === seen(s);
      const skips = s.head ? lines(`rerun-skips-${s.pr}-${s.head}`).filter(Boolean) : [];
      return { ...s, reruns, ...(skips.length ? { rerun_skips: skips } : {}), rerun_at: last ? new Date(last * 1000).toISOString() : null, changed_at: kept ? was.changed_at : s.at };
    },
  };
}

// The check builds in `dir`, as a pass begins: whether one was running then, or has started or ended since.
// One running at the start may die unrecorded meanwhile, after its PR was read as waiting on it.
export function buildsSeen(dir, since) {
  const wasOn = anyRunning(dir);
  return () => wasOn || movedSince(dir, since);
}

// Whether a job a pass collects is still out: a live read or host action, a check build, or a shadow
// review running for this batch or waiting to start on one of its PRs. Its end changes nothing in the
// queue. What cannot be read counts as out.
function jobsOut({ tickets, builds, slug, state }) {
  try {
    const rows = Object.values(tickets());
    if (rows.some((t) => waitingOnRead(t) && !t.park?.claim?.session) || builds()) return true;
    if (slug == null) return false;
    const prs = new Set(rows.map((t) => Number(t.result?.pr)).filter(Boolean));
    return shadowsRunning(slug, state) > 0 || Object.values(shadowItems(slug)).some((i) => ['queued', 'starting'].includes(i.state) && prs.has(Number(i.pr)));
  } catch { return true; }
}

// `left`: what the pass itself knows it left, each true or false. `said`: its report's lines, less
// the ticket table, whose questions and reasons are anyone's words. `retries`: the failed tickets reconcile
// holds, whose `due` no queue field holds. `due`: other times (ISO, or null) a pass is needed by.
// `tickets()`: the queue's tickets now.
export const leftOver = ({ left, said, retries, due = [], ...jobs }) => ({
  unfinished: left.some(Boolean) || jobsOut(jobs) || promisesPass(said),
  next_at: [...[...retries].map((f) => f.due), ...due].filter(Boolean).sort()[0] ?? null,
});
