// Whose Models snapshot this computer reads, and which revision of it is in force, from the store's pointers
// alone (models-store.mjs). It never loads the store itself, so the change stream's rebuild
// (desk-ui-events.mjs) can ask on every write.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deskConfigRoot, deskHome } from './desk-env.mjs';
import { localDay } from './machine.mjs';
import { ARENA } from './models-arena.mjs';
import { CATALOGUE, NAME, attemptPath } from './models-common.mjs';
import { modelsDir } from './usage-files.mjs';

// The file in an owner's folder naming its revision in force.
export const POINTER = 'current.json';

// Every owner with a revision on this computer. Throws where the folder holding them cannot be read.
export function ownersHere() {
  const root = dirname(modelsDir('any'));
  try { return readdirSync(root).filter((o) => NAME.test(o) && existsSync(join(root, o, POINTER))); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}

// The owner this computer's reads are for: the one named on the only line of <config root>/models-owner,
// else the one owner with a revision here. `owner_unset` where that file names none, or where two have one.
//   -> { owner, state: 'named' | 'only' | 'absent' | 'owner_unset' }, owner null for the last two
export function sessionOwner() {
  const unset = { owner: null, state: 'owner_unset' };
  try {
    const named = readFileSync(join(deskConfigRoot(), 'models-owner'), 'utf8').trim();
    return NAME.test(named) ? { owner: named, state: 'named' } : unset;
  } catch (e) { if (e.code !== 'ENOENT') return unset; }
  let owners = [];
  try { owners = ownersHere(); } catch { return unset; }
  return owners.length > 1 ? unset : owners.length ? { owner: owners[0], state: 'only' } : { owner: null, state: 'absent' };
}
// That owner where they have data here, else null. Throws where the folder holding it cannot be read.
export function ownerHere() {
  const { owner } = sessionOwner();
  return owner && ownersHere().includes(owner) ? owner : null;
}

// The day this computer last built the owner's routes (models-routes.mjs), and whether `day`'s are still to be built:
// never where there is no Models data to build them in. The supervisor asks on every tick.
export const routesStamp = () => join(deskHome(), 'models-routes-daily.json');
export function routesDue(day = localDay()) {
  try { if (JSON.parse(readFileSync(routesStamp(), 'utf8'))?.day === day) return false; } catch { /* never built */ }
  try { return ownersHere().length > 0; } catch { return false; }
}

// What the last look for archived scores came to (models-archive.mjs), kept beside `owner`'s snapshots, and whether
// another is due: a week after the last one completed, and no more than one a day where one did not.
const ARCHIVE_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
export const archiveStamp = (owner) => join(modelsDir(owner), 'archive.json');
export function archiveDue(now = Date.now()) {
  let owner;
  try { owner = ownerHere(); } catch { return false; }
  if (!owner) return false;
  try {
    const { day, checked_at } = JSON.parse(readFileSync(archiveStamp(owner), 'utf8'));
    return day !== localDay(new Date(now)) && !(Date.parse(checked_at) > now - ARCHIVE_EVERY_MS);
  } catch { return true; }
}
// What the promises check asks (promises.mjs): since when no look has been made, by its stamp, which each one writes as it
// starts, or null where none ever was. No gap where this computer reads for no owner with data here, as none is due.
export function archiveGaps() {
  const owner = ownerHere();
  if (!owner) return { gaps: [] };
  return { gaps: [{ name: 'Common Crawl\'s archive', why: 'Common Crawl\'s archive has not been looked in', since: statSync(archiveStamp(owner), { throwIfNoEntry: false })?.mtimeMs ?? null }] };
}
// The same of Arena's coding scores (models-arena.mjs), by what each read, refused or not, leaves: a gap once the last is
// over a day old, so that the next one settles it. None is counted before the first read: the daily run that makes it has
// a promise of its own.
export function arenaGaps(now = Date.now()) {
  const owner = ownerHere();
  const tried = owner && statSync(attemptPath(modelsDir(owner), ARENA), { throwIfNoEntry: false });
  return { gaps: tried && now - tried.mtimeMs > 24 * 60 * 60 * 1000 ? [{ name: 'Arena\'s coding scores', why: 'Arena\'s coding scores have not been read', since: tried.mtimeMs }] : [] };
}

// The owners with a revision here that this computer does not read for, or null where they cannot be listed.
export function othersHere() {
  const { owner } = sessionOwner();
  try { return ownersHere().filter((o) => o !== owner); } catch { return null; }
}

// What changes whenever a source of `owner`'s is read, refused or put back (models-catalogue.mjs's pointers and
// attempts), or null with none: enough to say one did, by the times their files were written.
export function sourcesOf(owner) {
  const dir = join(modelsDir(owner), CATALOGUE);
  try {
    const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    return files.length ? createHash('sha256').update(JSON.stringify(files.map((f) => [f, statSync(join(dir, f)).mtimeMs]))).digest('hex').slice(0, 16) : null;
  } catch { return null; }
}

// The number of `owner`'s revision in force, or null: enough to say it changed, never that it can be trusted.
export function revisionOf(owner) {
  try {
    const pin = JSON.parse(readFileSync(join(modelsDir(owner), POINTER), 'utf8'));
    return pin?.owner === owner && Number.isSafeInteger(pin.rev) ? pin.rev : null;
  } catch { return null; }
}
