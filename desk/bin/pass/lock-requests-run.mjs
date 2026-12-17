// A pass's reads and writes of the machine's lock queue (leases.mjs) for its resumable lock requests:
// the check of a `lock <class> free` park, whether a resume has a slot offered to it, and the "lock
// requests" step's snapshot and handlers. What they decide is lock-requests.mjs's.
import { listBatches } from '../batches.mjs';
import { readQueue } from '../batch-state.mjs';
import { workerSaidDone } from '../harvest.mjs';
import {
  advanceRequests,
  declineOffers,
  dropRequests,
  lockExitActs,
  resumableRequests,
} from '../leases.mjs';
import { lockFileRuns } from '../suite-wait.mjs';
import {
  lockFree,
  whenOff,
} from './lock-requests.mjs';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const firstLine = (e) => String(e?.message ?? e).split('\n')[0];

// One pass's lock requests. `env` is desk-env.mjs, `dry` a dry run, `queueFile` this batch's queue,
// `tickets()` its tickets as they stand, `rerun(key)` whether AUTOPILOT_RERUN lets the ticket run again
// after its worker finished, and `report` the pass's report.
//
// Made before any resume starts, as making it drops this repo's away requests once lock-exit-resume
// does not act (leases.mjs lockExitActs, which the worker's exitMode reads too): a resume would not take
// its request back then, and would queue behind the slot held for it. A parked ticket's and one already
// requeued's are dropped alike, and a lock park clears. A dry run drops none.
export function lockRequestsRun({ env, dry, queueFile, tickets, rerun = () => false, report }) {
  const began = Date.now();
  const advance = () => advanceRequests({ env, outside: lockFileRuns(env.lockDir()) });
  const acts = (() => { try { return lockExitActs(env); } catch { return false; } })();
  // Why the requests could not be dropped, which leaves the lock parks as they are.
  let dropFailed = null;
  if (!acts && !dry) {
    try {
      const drops = whenOff(resumableRequests(), env.repoSlug());
      if (drops.length) dropRequests(drops);
    } catch (e) { dropFailed = firstLine(e); }
  }
  // The queue's rows for a lock park's check: read once a pass, having moved its handoffs on, so a slot
  // that freed since the last pass is offered to the request it is held for before the park is checked.
  // A dry run only reads. Null where the store could not be read.
  let rows;
  const parkRows = () => {
    if (rows === undefined) { try { rows = dry ? resumableRequests() : advance(); } catch { rows = null; } }
    return rows;
  };
  return {
    // Whether `ticket`'s park on the `pool` lock holds: checkCond's { holds, note }, or a throw where it
    // could not be checked.
    parkFree(ticket, pool) {
      if (acts) return lockFree(parkRows(), { repo: env.repoSlug(), ticket, pool });
      if (dropFailed) throw new Error(`its lock requests could not be dropped: ${dropFailed}`);
      return { holds: true, note: `lock-exit-resume no longer acts, so its lock requests were ${dry ? 'not dropped (dry run)' : 'dropped'} and its resume queues afresh` };
    },
    // Whether ticket `t`, a resume whose lock park cleared (lock_resume, parks.mjs requeueCleared), has a
    // slot offered to its request now, read afresh: that slot waits for it alone, so it joins no queue.
    offered(t) {
      if (!t.lock_resume) return false;
      try { return lockFree(resumableRequests(), { repo: env.repoSlug(), ticket: t.key, pool: t.lock_resume.pool }).offered === true; } catch { return false; }
    },
    // The "lock requests" step's snapshot (lock-requests.mjs decideLockRequests).
    snapshot() {
      let requests = null;
      try { requests = resumableRequests(); } catch { /* an unreadable store drops nothing */ }
      let repo = null;
      try { repo = env.repoSlug(); } catch { /* outside a repo there are no batches */ }
      let all = null;
      let finished = null;
      if (requests?.length && repo != null) {
        try {
          // A transfer writes a ticket into its new batch before taking it out of its old one, so reading
          // the other batches on both sides of this batch's queue never misses a ticket moving between two.
          const others = () => listBatches(repo).filter((b) => resolve(b.queue) !== resolve(queueFile) && existsSync(b.queue))
            .flatMap((b) => Object.entries(readQueue(b.queue).tickets ?? {}).map(([k, t]) => [k, t, b.state]));
          const before = others();
          all = new Map(Object.entries(tickets()));
          // Each ticket's worker log is in the state folder of the batch that holds it.
          const own = env.stateDir();
          const stateOf = new Map([...all.keys()].map((k) => [k, own]));
          for (const [k, t, state] of [...before, ...others()]) if (!all.has(k)) { all.set(k, t); stateOf.set(k, state); }
          finished = new Map();
          for (const r of requests) {
            if (r.repo !== repo || r.away == null || all.get(r.ticket)?.state !== 'triaged' || finished.has(r.ticket)) continue;
            finished.set(r.ticket, rerun(r.ticket) ? false : workerSaidDone(stateOf.get(r.ticket), r.ticket));
          }
        } catch { all = null; finished = null; /* a batch that does not read may hold the ticket */ }
      }
      let mine = null;
      try { mine = new Set(Object.keys(tickets() ?? {})); } catch { /* an unread queue declines nothing */ }
      return { requests, tickets: all, finished, repo, own: mine, began, dry };
    },
    handlers: {
      'drop-requests': (a) => { try { dropRequests(a.drops); } catch (e) { report.failed.push(`lock requests: could not drop ${a.drops.map((d) => d.ticket).join(', ')}: ${firstLine(e)}`); } },
      'decline-offers': (a) => { try { declineOffers(a.declines); } catch (e) { report.failed.push(`lock requests: could not hand on the slots offered to ${a.declines.map((d) => d.ticket).join(', ')}: ${firstLine(e)}`); } },
      'advance-requests': () => { try { advance(); } catch (e) { report.failed.push(`lock requests: could not move the queue's handoffs on: ${firstLine(e)}`); } },
    },
  };
}
