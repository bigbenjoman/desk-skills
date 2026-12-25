// What every repair of the unblock pass (unblock-acts.mjs) shares: the shape of its ledger lines, and the
// lock that keeps a pass out of a batch while one is made there.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tryLockFile, unlockFile } from './dir-lock.mjs';

export const print = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16); // cut-ok: a hash
export const NONE = { startable: [], closes: [] };
export const entry = (e) => ({ trigger: 'tick', batch: null, act: null, who: 'desk', authority: 'desk-auto', desk_may_act: 'yes', frees: NONE, since: null, ...e });
export const freesOf = (r) => (r ? { startable: r.frees.startable, closes: r.frees.closes } : NONE);
export const nameOf = (b) => b.batch ?? 'standing';

// `fn` with the batch at `stateDir` held as a pass holds it, so none starts a worker or runs its checks
// meanwhile. -> null where a pass holds it already.
export async function heldAsPass(stateDir, fn) {
  const file = join(stateDir, 'orchestrator.lock');
  if (tryLockFile(file, { by: 'unblock-pass.mjs' }) !== true) return null;
  try { return await fn(); } finally { unlockFile(file); }
}
