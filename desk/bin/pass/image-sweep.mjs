// The screenshots a pass keeps under its state's images/ folder: each ticket's folder, its
// <key>.tags.json and its <key>.upload.log. They are kept while an open PR names the ticket (prNames),
// while a queue of the repo holds it queued, triaged or running, and while it is parked or failed with no
// PR yet; past that no PR is left to upload them to, so the pass removes them (decideImageSweep) and logs
// one line a ticket naming why.
import { readQueue } from '../batch-state.mjs';
import { prOpen } from '../batches.mjs';
import { prNames } from '../recoveries.mjs';
import { readUploadQueue } from '../upload-queue.mjs';
import { repoOwners } from './ticketless-prs.mjs';
import {
  existsSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';

const SIDE_FILE = /^(.+)\.(tags\.json|upload\.log)$/;
// The states a round of work is under way in: it may yet capture shots, or open the PR they go to.
const UNDER_WAY = new Set(['queued', 'triaged', 'running']);

// The tickets with anything under `dir`, each with the paths that are its: { key, paths }.
export function imageEntries(dir) {
  if (!dir || !existsSync(dir)) return [];
  const byKey = new Map();
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const key = e.isDirectory() ? e.name : SIDE_FILE.exec(e.name)?.[1];
    if (!key) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), join(dir, e.name)]);
  }
  return [...byKey].map(([key, paths]) => ({ key, paths }));
}

// What to remove, as [{ key, paths, why }]. `entries` is imageEntries, `openPrs` every open PR (null
// unread), `tickets` every queue record of the repo and `unread` whether a queue could not be read:
// either unread removes nothing, since a ticket it holds could still be owed its upload.
export function decideImageSweep({ entries, openPrs, tickets, unread }) {
  if (unread || !Array.isArray(openPrs)) return [];
  const out = [];
  for (const { key, paths } of entries) {
    if (openPrs.some(prNames(key))) continue;
    const recs = tickets.filter((t) => t?.key === key);
    if (recs.some((t) => UNDER_WAY.has(t.state))) continue;
    const pr = recs.map((t) => t.result?.pr ?? t.draft_pr).find((n) => n != null);
    const held = recs.find((t) => t.state !== 'done')?.state;
    if (held && pr == null) continue;
    const why = !recs.length ? 'no queue holds it and no open PR names it'
      : `it is ${held ?? 'done'} and no open PR names it${pr != null ? ` (#${pr} merged or closed)` : ''}`;
    out.push({ key, paths, why, pr });
  }
  return out;
}

// Removes each of `stale` (decideImageSweep). -> the report's lines.
export function sweepImages(stale) {
  return stale.map(({ key, paths, why }) => {
    try {
      for (const p of paths) rmSync(p, { recursive: true, force: true });
      return `${key} screenshots removed, as ${why}`;
    } catch (e) { return `${key} screenshots: could not remove them (${String(e?.message ?? e).split('\n')[0]}), as ${why}`; }
  });
}

// The pass's step over `dir`: `tickets` its own queue's records, `others` the repo's other batches
// (batches.mjs listBatches, read with `read`), `lists` its PR lists (pr-lists.mjs prLists). A ticket the
// kept open list would clear is read again live, for a PR opened since; one whose recorded PR still reads
// open (`isOpen`, batches.mjs prOpen) or that the machine's upload queue still holds a job for (`uploads`)
// is kept, since the pass's open list can predate a PR its worker opened during the pass. -> the report's lines.
export function imageSweepStep({ dir, tickets, others, lists, read = readQueue, isOpen = prOpen, uploads = () => readUploadQueue().jobs }) {
  const entries = imageEntries(dir);
  if (!entries.length) return [];
  const owners = repoOwners(others, read, { tickets, heads: [] });
  const decide = (openPrs) => decideImageSweep({ entries, openPrs, tickets: owners.tickets, unread: owners.unread.length > 0 });
  let stale = [];
  try {
    const kept = lists.open().prs, keys = decide(kept).map((s) => s.key);
    const queued = uploads();
    stale = decide([...kept, ...(keys.length ? lists.openConfirmed((l) => l.prs.filter((p) => keys.some((k) => prNames(k)(p)))) : [])])
      .filter((s) => !queued.some((j) => j.key === s.key) && !(s.pr != null && isOpen(s.pr)));
  } catch { /* unread: nothing is removed */ }
  return sweepImages(stale);
}
