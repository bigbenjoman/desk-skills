#!/usr/bin/env node
// The one item to push while nothing runs: of what needs the person in this repo (needs-you.mjs collect),
// those waiting UNBLOCK_AFTER_MS or more, the one holding the most tickets (a base sync, which freezes
// every spawn, holds them all), ties in collect's own order. The supervisor's idle check-in runs the CLI
// only while no worker runs in any of the repo's batches, and sends its push once per key.
//   node unblock-push.mjs step     prints JSON { push: {key, text} | null, lines }
// Nothing is read from GitHub: the list is built from the batches' own state.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { clipText } from './cut-text.mjs';
import * as E from './desk-env.mjs';
import { collect, forInfo } from './needs-you.mjs';
import { itemTicket } from './needs-you-shared.mjs';

export const UNBLOCK_AFTER_MS = 2 * 60 * 60 * 1000;
const NEED_CHARS = 200;

// When the item started waiting on the person: a failed ticket from its failure (collect dates it from
// when it was added), unknown when that was not recorded; anything else from collect's `since`.
const waitStart = (i) => {
  if (i.t?.state !== 'failed') return i.since;
  const at = Date.parse(i.t.failed?.at ?? '');
  return Number.isFinite(at) ? at : null;
};
const held = (i) => (i.holdsAll ? Infinity : i.behind ?? 0);

// Of `items` (collect's, already ranked) in repo `slug` waiting UNBLOCK_AFTER_MS by `now`, the first
// holding the most tickets, or null. An item queued for an interactive session (a browser read), or
// listed for information only (forInfo), is never pushed.
export function pickUnblock(items, slug, now) {
  let best = null;
  for (const i of items) {
    const since = waitStart(i);
    if (i.queued || forInfo(i) || i.r?.slug !== slug || !Number.isFinite(since) || now - since < UNBLOCK_AFTER_MS) continue;
    if (!best || held(i) > held(best)) best = i;
  }
  return best;
}

// Its push, keyed by the item and when its wait started, so a new park on the same ticket is a new key.
export function unblockPush(i, now) {
  const since = waitStart(i);
  const hours = Math.floor((now - since) / 3600000);
  const behind = i.behind ?? 0;
  const holds = i.holdsAll ? 'every ticket waiting to spawn held behind it'
    : behind ? `${behind} ticket${behind === 1 ? '' : 's'} held behind it` : 'no ticket held behind it';
  const need = String(i.need ?? '').replace(/\s+/g, ' ').trim();
  const cut = clipText(need, NEED_CHARS);
  const ticket = itemTicket(i);
  return {
    key: `unblock:${i.r.word}:${i.t.key}:${i.kind}:${since}`,
    text: `Nothing is running. Answer ${ticket ?? 'this'} first (${holds}, waiting ${hours} h): ${cut}`,
  };
}

function step(now = Date.now()) {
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
