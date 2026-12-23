// Whose Models snapshot this computer reads, and which revision of it is in force, from the store's pointers
// alone (models-store.mjs). It loads nothing of the store, so the change stream's rebuild
// (desk-ui-events.mjs) can ask on every write.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deskConfigRoot } from './desk-env.mjs';
import { modelsDir } from './usage-files.mjs';

export const OWNER = /^[a-z0-9][a-z0-9-]{0,62}$/;
// The file in an owner's folder naming its revision in force.
export const POINTER = 'current.json';

// The owner this computer's reads are for: the one named on the only line of <config root>/models-owner,
// else the one owner with a revision here. `owner_unset` where that file names none, or where two have one.
//   -> { owner, state: 'named' | 'only' | 'absent' | 'owner_unset' }, owner null for the last two
export function sessionOwner({ usage } = {}) {
  const unset = { owner: null, state: 'owner_unset' };
  try {
    const named = readFileSync(join(deskConfigRoot(), 'models-owner'), 'utf8').trim();
    return OWNER.test(named) ? { owner: named, state: 'named' } : unset;
  } catch (e) { if (e.code !== 'ENOENT') return unset; }
  let owners = [];
  const root = dirname(modelsDir('any', usage));
  try { owners = readdirSync(root).filter((o) => OWNER.test(o) && existsSync(join(root, o, POINTER))); } catch (e) { if (e.code !== 'ENOENT') return unset; }
  return owners.length > 1 ? unset : owners.length ? { owner: owners[0], state: 'only' } : { owner: null, state: 'absent' };
}

// The number of `owner`'s revision in force, or null: enough to say it changed, never that it can be trusted.
export function revisionOf(owner, { usage } = {}) {
  try {
    const pin = JSON.parse(readFileSync(join(modelsDir(owner, usage), POINTER), 'utf8'));
    return pin?.owner === owner && Number.isSafeInteger(pin.rev) ? pin.rev : null;
  } catch { return null; }
}
