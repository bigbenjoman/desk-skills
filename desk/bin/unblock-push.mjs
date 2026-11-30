#!/usr/bin/env node
// The one item to push while nothing runs (DS-1130): of what needs the person in this repo (needs-you.mjs
// collect, in its own order: production broken, then the most tickets held behind, then the oldest),
// the first that has waited UNBLOCK_AFTER_MS or more. The supervisor's idle check-in runs the CLI only
// while no worker runs in any of the repo's batches, and sends its push once per key, ever.
//   node unblock-push.mjs step     prints JSON { push: {key, text} | null, lines }
// Nothing is read from GitHub: the list is built from the batches' own state.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { collect } from './needs-you.mjs';

export const UNBLOCK_AFTER_MS = 2 * 60 * 60 * 1000;
export const UNBLOCK_KEY = 'unblock:';
const NEED_CHARS = 200;

// The first of `items` (collect's, already ranked) in repo `slug` waiting UNBLOCK_AFTER_MS by `now`, or null.
export function pickUnblock(items, slug, now) {
  return items.find((i) => i.r?.slug === slug && Number.isFinite(i.since) && now - i.since >= UNBLOCK_AFTER_MS) ?? null;
}

// Its push: keyed as needs-you's list --json keys the item, so the same item is the same key.
export function unblockPush(i, now) {
  const hours = Math.floor((now - i.since) / 3600000);
  const behind = i.behind ?? 0;
  const holds = behind ? `${behind} ticket${behind === 1 ? '' : 's'} held behind it` : 'no ticket held behind it';
  const need = String(i.need ?? '').replace(/\s+/g, ' ').trim();
  const cut = need.length > NEED_CHARS ? `${need.slice(0, NEED_CHARS - 1)}…` : need;
  return {
    key: `${UNBLOCK_KEY}${i.r.word}:${i.t.key}:${i.kind}`,
    text: `Nothing is running. Answer ${i.t.key} first (${holds}, waiting ${hours} h): ${cut}`,
  };
}

export function step(now = Date.now()) {
  const slug = E.repoSlug();
  const i = pickUnblock(collect({ now, reads: null, ciRed: null }).items, slug, now);
  return i ? { push: unblockPush(i, now), lines: [] } : { push: null, lines: [] };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

if (isMain) {
  if (process.argv[2] !== 'step') {
    console.error('usage: unblock-push.mjs step');
    process.exit(2);
  }
  console.log(JSON.stringify(step()));
}
