// suite: unblock push (DS-1130: the item that frees the most, pushed while nothing runs)
// layer: L1
import { pickUnblock, unblockPush, UNBLOCK_AFTER_MS } from '../desk/bin/unblock-push.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const now = Date.parse('2026-11-30T12:00:00Z');
const H = 3600000;
const r = { slug: 'acme__widgets', word: 'widgets' };
const other = { slug: 'acme__other', word: 'other' };
// needs-you collect's items, already in its order: most tickets held behind first.
const item = (key, behind, waited, at = r, need = `${key} asks which colour`) => ({ r: at, t: { key }, kind: 'parked', behind, since: now - waited, need });
const items = [item('Y-1', 5, 1 * H), item('O-1', 4, 3 * H, other), item('A-1', 3, 2 * H), item('B-1', 1, 30 * H)];

t('AC1 the first item older than 2 hours in this repo is picked: the one holding the most tickets', pickUnblock(items, r.slug, now)?.t.key, 'A-1');
t('AC1 an item younger than 2 hours is never picked, however many wait behind it', pickUnblock([item('Y-1', 9, UNBLOCK_AFTER_MS - 1)], r.slug, now), null);
t('AC1 an item exactly 2 hours old is picked', pickUnblock([item('E-1', 0, UNBLOCK_AFTER_MS)], r.slug, now)?.t.key, 'E-1');
t('AC1 an item with no time it started waiting is never picked', pickUnblock([{ ...item('N-1', 2, 3 * H), since: null }], r.slug, now), null);
t('AC1 nothing old enough in this repo picks nothing', pickUnblock(items.slice(0, 2), r.slug, now), null);

const p = unblockPush(items[2], now);
t('AC2 the push is keyed as needs-you keys the item, so the same item is the same key', p.key, 'unblock:widgets:A-1:parked');
t('AC1 the push names the item, how many wait behind it and how long it has waited', p.text, 'Nothing is running. Answer A-1 first (3 tickets held behind it, waiting 2 h): A-1 asks which colour');
t('AC1 one ticket behind is said in the singular', unblockPush(items[3], now).text.includes('(1 ticket held behind it, waiting 30 h)'), true);
t('AC1 an item nothing waits behind says so', unblockPush(item('Z-1', 0, 4 * H), now).text.includes('(no ticket held behind it, waiting 4 h)'), true);
const long = unblockPush(item('L-1', 1, 3 * H, r, `x${'y'.repeat(400)}\nz`), now).text;
t('a long question is cut to fit a notification', long.endsWith('…') && long.length < 300, true);

console.log(fails ? `${fails} failed` : 'all passed');
process.exitCode = fails ? 1 : 0;
