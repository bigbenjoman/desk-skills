// The screenshots a pass keeps under its state's images/ folder: each ticket's folder, its
// <key>.tags.json and its <key>.upload.log. They are kept while an open PR names the ticket (prNames) or a
// queue of the repo holds it in a state other than done; past that no PR is left to upload them to, so
// the pass removes them (decideImageSweep) and logs one line a ticket naming why.
import { prNames } from '../recoveries.mjs';
import {
  existsSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';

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

// Removes each of `stale` (decideImageSweep); `dry` removes nothing. -> the report's lines.
export function sweepImages(stale, { dry = false } = {}) {
  return stale.map(({ key, paths, why }) => {
    if (dry) return `${key} screenshots: would remove them (dry run), as ${why}`;
    try {
      for (const p of paths) rmSync(p, { recursive: true, force: true });
      return `${key} screenshots removed, as ${why}`;
    } catch (e) { return `${key} screenshots: could not remove them (${String(e?.message ?? e).split('\n')[0]}), as ${why}`; }
  });
}
