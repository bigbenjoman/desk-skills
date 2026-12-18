// The screenshots a pass keeps under its state's images/ folder: each ticket's folder, its
// <key>.tags.json and its <key>.upload.log. They are kept while an open PR names the ticket (prNames) or a
// queue of the repo holds it in a state other than done; past that no PR is left to upload them to, so
// the pass removes them (decideImageSweep) and logs one line a ticket naming why.
import { listBatches } from '../batches.mjs';
import { readQueueAt } from '../queue-store.mjs';
import { prNames } from '../recoveries.mjs';
import {
  existsSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import {
  join,
  resolve,
} from 'node:path';

const SIDE_FILE = /^(.+)\.(tags\.json|upload\.log)$/;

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
    if (recs.some((t) => t.state !== 'done')) continue;
    const pr = recs.map((t) => t.result?.pr).find((n) => n != null);
    const why = !recs.length ? 'no queue holds it and no open PR names it'
      : `it is done and no open PR names it${pr != null ? ` (#${pr} merged or closed)` : ''}`;
    out.push({ key, paths, why });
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

// The queue files of the repo's other batches, standing or named, beside `queueFile`.
export function otherQueueFiles(queueFile) {
  let batches = [];
  try { batches = listBatches(); } catch { /* outside a repo there are no other batches */ }
  return batches.map((b) => b.queue).filter((f) => resolve(f) !== resolve(queueFile) && existsSync(f));
}

// The pass's step over `dir`: `tickets` its own queue's records, `queueFiles` the repo's other queues
// (otherQueueFiles), `lists` its PR lists (pr-lists.mjs prLists). A ticket the kept open list would clear
// is read again live, for a PR opened since. -> the report's lines.
export function imageSweepStep({ dir, tickets, queueFiles, lists }) {
  const entries = imageEntries(dir);
  if (!entries.length) return [];
  const others = queueFiles.map(readQueueAt);
  const all = [...tickets, ...others.flatMap((q) => Object.values(q?.tickets ?? {}))];
  const decide = (openPrs) => decideImageSweep({ entries, openPrs, tickets: all, unread: others.some((q) => q == null) });
  let openPrs = null;
  try {
    const kept = lists.open().prs, keys = decide(kept).map((s) => s.key);
    openPrs = [...kept, ...(keys.length ? lists.openConfirmed((l) => l.prs.filter((p) => keys.some((k) => prNames(k)(p)))) : [])];
  } catch { /* unread: nothing is removed */ }
  return sweepImages(decide(openPrs));
}
