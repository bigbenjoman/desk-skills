// Slots a pass has counted under the borrow lock and not yet started, so that it holds the lock only
// while it counts (borrow.mjs takeBorrowLock), never through its spawns, which can take minutes. Under
// the lock the pass writes a claim: how many local workers and cloud sessions it may start into its
// queue, and the keys of the tickets it may start. It then lets the lock go, and every other pass counts
// the claim's slots as running in that queue (borrow.mjs otherQueues), the claimed tickets' files as
// held (pass/budget.mjs countElsewhere) and the ports the pass hands out as taken (pass.mjs
// otherQueuePorts), as the lock made them wait for before. A claim's slots fall by each of its queue's
// tickets recorded running since it was made, which other passes count as running already, and it is
// dropped once its pass has started what it claimed. A claim whose pass has exited counts nothing, so
// slots claimed by a pass that died before it spawned are free again on the next pass.
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as E from './desk-env.mjs';
import { holds, writeJsonAtomic } from './dir-lock.mjs';
import { runningHere, runsInCloud } from './pass/shared.mjs';

// Beside the borrow lock, in DESK_LOCK_DIR: one file per pass, named by its pid.
export const CLAIMS_DIR = 'desk-borrow-claims';

// Claim `local` slots and `cloud` sessions for queue `queue`, and the tickets `keys`, under `lock`
// (takeBorrowLock's answer), then release the lock. -> { ok: true, release, update, claimed }: release
// drops the claim, update({ local, port }) narrows its local slots to `local` (never raises them) or adds a
// port the pass handed out. The lock as it was where it was not taken, or where the claim cannot be
// written: then the pass keeps the lock, as it did before claims, so the count it made stays its own.
export function claimSlots(lock, { queue, slug = null, batch = null, local = 0, cloud = 0, keys = [], dir = E.lockDir(), pid = process.pid, now = Date.now() }) {
  if (!lock?.ok) return lock;
  const claimed = { local: Math.max(0, local), cloud: Math.max(0, cloud) };
  if (!claimed.local && !claimed.cloud) {
    lock.release();
    return { ok: true, release: () => {}, update: () => {}, claimed };
  }
  const file = join(dir, CLAIMS_DIR, `${pid}.json`);
  const record = { pid, queue: resolve(queue), slug, batch, ...claimed, keys, ports: [], at: new Date(now).toISOString() };
  try { writeJsonAtomic(file, record); } catch { return lock; }
  lock.release();
  let dropped = false;
  const release = () => { dropped = true; try { rmSync(file, { force: true }); } catch { /* gone */ } };
  const update = ({ local: l = null, port = null } = {}) => {
    if (dropped) return;
    if (l != null) claimed.local = record.local = Math.max(0, Math.min(record.local, l));
    if (port != null) record.ports.push(port);
    try { writeJsonAtomic(file, record); } catch { /* the claim stands as last written */ }
  };
  process.on('exit', release);
  return { ok: true, release, update, claimed };
}

// The local slots a pass claims: the tickets it may start (`tickets`, every one, as a cloud-able ticket
// starts here when the cloud refuses it) up to its ticket slots, plus a due blind audit, a queued shadow
// review and a base worker (`audit`, `shadow`, `base`), which take a slot of the same room: never more
// than the machine's room and the repo's (`machine`, `repo`), or for a base worker the repo's room for
// one (`baseRepo`, decideSlots). `started` is the starts it has made since it claimed, as it narrows the
// claim; a start beyond the ticket slots (a base worker) never takes the audit's or review's slot from it.
export const claimLocal = ({ slots, machine, repo, baseRepo = repo, tickets, audit = false, shadow = false, base = false, started = 0 }) =>
  Math.max(0, Math.min(Math.max(0, Math.min(slots - started, tickets)) + Number(!!audit) + Number(!!shadow) + Number(!!base), Math.min(machine, base ? Math.max(repo, baseRepo) : repo) - started));

// Every claim whose pass still runs. One whose pid has exited, or now belongs to a process started
// after the claim was made, is left out.
export function liveClaims(dir = E.lockDir()) {
  let names;
  try { names = readdirSync(join(dir, CLAIMS_DIR)).filter((n) => /^\d+\.json$/.test(n)); } catch { return []; }
  const out = [];
  for (const n of names) {
    let c;
    try { c = JSON.parse(readFileSync(join(dir, CLAIMS_DIR, n), 'utf8')); } catch { continue; }
    if (c && Number.isInteger(c.pid) && holds(c.pid, Date.parse(c.at) || null)) out.push(c);
  }
  return out;
}

// What `claims` still hold in queue `q` at `path`: each claim's slots, less its queue's tickets recorded
// running (running_at) since the claim was made, here or in a cloud session, and the tickets and ports
// it claimed. -> { local, cloud, keys, ports }
export function claimedIn(claims, path, q) {
  const at = resolve(path);
  let local = 0, cloud = 0;
  const keys = [], ports = [];
  for (const c of claims) {
    if (c.queue !== at) continue;
    const since = Date.parse(c.at);
    const started = Object.values(q?.tickets ?? {}).filter((t) => t?.state === 'running' && Date.parse(t.running_at ?? '') >= since);
    local += Math.max(0, (c.local ?? 0) - started.filter(runningHere).length);
    cloud += Math.max(0, (c.cloud ?? 0) - started.filter(runsInCloud).length);
    keys.push(...(Array.isArray(c.keys) ? c.keys : []));
    ports.push(...(Array.isArray(c.ports) ? c.ports.map(Number).filter((p) => p > 0) : []));
  }
  return { local, cloud, keys, ports };
}

// What a pass holding the borrow lock is doing, for a pass that waited on it to name: its repo and
// batch, and since when.
export function passDoing(now = Date.now()) {
  let slug = null, batch = null;
  try { slug = E.repoSlug(); batch = E.batchName(); } catch { /* outside a repo */ }
  return `${slug ? `${slug.replace('__', '/')}'s` : 'a'} pass${batch ? ` (batch ${batch})` : ''}, counting its free slots since ${new Date(now).toISOString().slice(11, 19)}Z`;
}
