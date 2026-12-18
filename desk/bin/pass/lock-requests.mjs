// The "lock requests" step of a pass, as a decision: the resumable lock requests this repo's tickets
// left in the machine's lease queue (leases.mjs, lock-durable-requests) whose ticket has ended. A request
// keeps its place for its ticket's resume, so one whose ticket is done, failed, dropped from every batch,
// parked on something other than the lock, or triaged with a worker that already printed AUTOPILOT_DONE
// (which eligibility respawns only under AUTOPILOT_RERUN) would hold that place for a resume that never
// comes. Pure: it reads only the snapshot it is given.
//
// The snapshot:
//   requests  leases.mjs resumableRequests' rows ({ want, pool, repo, ticket, away, ... }), or null when
//             the lease store could not be read
//   tickets   Map key -> ticket of every ticket in every one of the repo's batches, or null when any
//             batch could not be read
//   finished  Map key -> whether the ticket's worker printed AUTOPILOT_DONE (harvest.mjs workerSaidDone,
//             null where its log could not be read), for each triaged ticket with an away request
//   repo      this repo's slug
//   own       the keys of this batch's own tickets
//   began     when this pass began (ms): an offer made before it stood through the pass's spawns
//   dry       a dry run

import { LOCK_KIND } from '../clears-when.mjs';
import { SLOTS } from '../leases.mjs';
import { runsInCloud } from './shared.mjs';

// The park.clears_when kind of a ticket parked until its lock slot is granted.
export const LOCK_PARK_KIND = LOCK_KIND;

// Whether a `lock <class> free` park holds (clears-when.mjs), from the queue's resumable requests
// (`rows`, leases.mjs advanceRequests' or resumableRequests' rows, null where unread): the ticket's
// request in that class's pool is offered a slot, so its resume takes it; or it is passed or idle,
// offered a slot again only after another run's grant there (leases.mjs advanceWants), which a quiet
// pool never gives, so only a resume that asks again can; or it is gone (dropped, or the lever turned
// off), so the resume queues afresh. It does not hold while the request waits away for room. Throws
// where the queue could not be read, so the check is said to have failed rather than to hold.
export function lockFree(rows, { repo, ticket, pool }) {
  if (!Array.isArray(rows)) throw new Error('the lease store could not be read');
  const slot = `slot:${SLOTS[pool] ?? pool}`;
  const r = rows.find((x) => x.repo === repo && x.ticket === ticket && x.pool === slot);
  if (!r) return { holds: true, note: 'its request is no longer in the queue, so its resume asks again' };
  if (r.offered != null) return { holds: true, offered: true, note: `a slot was offered to its request at ${r.offered}` };
  if (r.idle != null) return { holds: true, note: 'its request missed its handoffs and is offered no more slots, so its resume asks again' };
  if (r.passed != null) return { holds: true, note: 'its request missed its handoff and waits for another grant, so its resume asks again' };
  if (r.away == null) return { holds: false, note: 'its request is held by a live run' };
  return { holds: false, note: 'its request waits in the queue' };
}

// The drops (leases.mjs dropRequests) once lock-exit-resume no longer acts: every request of `repo`
// left away in `rows`, as no run takes one back then.
export const whenOff = (rows, repo) => rows.filter((r) => r.repo === repo && r.away != null)
  .map((r) => ({ repo, ticket: r.ticket, why: 'lock-exit-resume no longer acts, so its resume queues afresh' }));

// Why ticket `t` will not resume its lock request, or null while it may. `finished` is whether its
// worker printed AUTOPILOT_DONE: true, false, or null where that could not be read, which keeps it.
export function endedWhy(key, t, finished = false) {
  if (!t) return `${key} is in none of this repo's batches`;
  if (t.state === 'done' || t.state === 'failed') return `${key} is ${t.state}`;
  if (t.state === 'parked' && t.park?.clears_when?.kind !== LOCK_PARK_KIND) return `${key} is parked on something other than the lock`;
  // A handoff or fix try moved to a cloud session (pass.mjs spawnCloud, pushed-cloud) never resumes here.
  // runsInCloud, not location alone: a local try on a cloud-opened PR keeps location=cloud and resumes here.
  if (runsInCloud(t)) return `${key} runs in a cloud session`;
  // The eligibility step respawns a triaged ticket whose worker already finished only under
  // AUTOPILOT_RERUN, which the snapshot reads as not finished.
  if (t.state === 'triaged' && finished === true) return `${key}'s worker already finished (it printed AUTOPILOT_DONE)`;
  return null;
}

// -> actions:
//   { type: 'drop-requests', drops }  remove the away requests of each ended ticket ([{ repo, ticket, why }])
//   { type: 'decline-offers', declines }  hand on the slot offered to each of this batch's tickets this pass
//                                     did not resume ([{ repo, ticket, offered, why }])
//   { type: 'out', line }             a report line for each
//   { type: 'advance-requests' }      move the queue's handoffs on (leases.mjs advanceRequests), while any request waits away
// Nothing is dropped when the store or any batch is unread, nor in a dry run.
export function decideLockRequests(s) {
  if (!Array.isArray(s.requests) || !s.requests.length) return [];
  const out = [];
  if (s.tickets) {
    const drops = [];
    for (const r of s.requests) {
      if (r.repo !== s.repo || r.away == null || drops.some((d) => d.ticket === r.ticket)) continue;
      const why = endedWhy(r.ticket, s.tickets.get(r.ticket), s.finished?.get(r.ticket) ?? null);
      if (why) drops.push({ repo: r.repo, ticket: r.ticket, why: `${why}, so its lock request is dropped` });
    }
    if (drops.length && !s.dry) out.push({ type: 'drop-requests', drops });
    for (const d of drops) out.push({ type: 'out', line: `${d.ticket} lock request: ${d.why}${s.dry ? ' (dry run: would drop)' : ''}` });
    // A slot offered before this pass began stood through its spawns: where this batch's ticket is not
    // running now, the pass did not resume it, so the slot goes to the next request.
    const declines = [];
    for (const r of s.requests) {
      if (r.repo !== s.repo || r.away == null || r.offered == null || !s.own?.has(r.ticket) || drops.some((d) => d.ticket === r.ticket)) continue;
      if (!(Date.parse(r.offered) < s.began)) continue;
      const t = s.tickets.get(r.ticket);
      if (t?.state === 'running') continue;
      declines.push({ repo: r.repo, ticket: r.ticket, offered: r.offered, why: `${r.ticket} is ${t?.state ?? 'not in a batch'} and this pass did not resume it, so the slot offered at ${r.offered} goes to the next request` });
    }
    if (declines.length && !s.dry) out.push({ type: 'decline-offers', declines });
    for (const d of declines) out.push({ type: 'out', line: `${d.ticket} lock request: ${d.why}${s.dry ? ' (dry run: would hand on)' : ''}` });
  }
  if (!s.dry && s.requests.some((r) => r.away != null)) out.push({ type: 'advance-requests' });
  return out;
}
