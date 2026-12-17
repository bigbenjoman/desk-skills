// The design copies a worker can read for a ticket parked on a claude.ai artifact (needs-you.mjs's
// artifacts item): published on the repo's design refs, saved under its Design canvases directory on
// its batch's base, or snapshotted in the batch's state.
import { designDirOf } from './config-schema.mjs';
import {
  canonicalUrl,
  publishedDesigns,
  savedAt,
  snapshotOf,
} from './desk-design.mjs';
import { repoConfigValue } from './desk-env.mjs';
import { defaultOf } from './needs-you-reads.mjs';

// Batch `r`'s repo's own checkout (config repo-root), or the repo the batch names.
export const rootOf = (r) => repoConfigValue(r.slug, 'repo-root') ?? r.repo;
// The copies a worker can read on the repo's batch's base: those published on its design refs
// (desk-design publishedDesigns, fetched from origin first) and those saved under its Design canvases
// directory, as desk-design's savedAt reads them (origin/<base> where fetched), or none.
export function savedOnBase(r) {
  let dir = null; try { dir = designDirOf(repoConfigValue(r.slug, 'design-dir')); } catch { /* a folder outside the repo */ }
  if (!dir) return [];
  let published = [];
  try { published = publishedDesigns(rootOf(r), dir).designs; } catch { /* no clone to read */ }
  const base = r.q?.base ?? defaultOf(r);
  for (const ref of [`origin/${base}`, base]) { try { return [...published, ...savedAt(rootOf(r), dir, ref)]; } catch { /* no such ref */ } }
  return published;
}
// The artifact URLs of <urls> with no copy a worker can read: no snapshot in <r>'s state and none of
// <saved> (savedOnBase).
export const uncopied = (r, urls, saved) => urls.filter((u) => !snapshotOf(r.stateDir, u) && !saved.some((c) => canonicalUrl(c.url) === canonicalUrl(u)));
