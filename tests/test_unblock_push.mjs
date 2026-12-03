// suite: unblock push (DS-1130: the item that frees the most, pushed while nothing runs)
// layer: L1
import { pickUnblock, unblockPush, UNBLOCK_AFTER_MS } from '../desk/bin/unblock-push.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const now = Date.parse('2026-11-30T12:00:00Z');
const H = 3600000;
const r = { slug: 'acme__widgets', word: 'widgets' };
const other = { slug: 'acme__other', word: 'other' };
// needs-you collect's items, in its order: production broken, then base sync, then most held behind.
const item = (key, behind, waited, at = r, need = `${key} asks which colour`) => ({ r: at, t: { key }, kind: 'parked', behind, since: now - waited, need });
const items = [item('Y-1', 5, 1 * H), item('O-1', 4, 3 * H, other), item('A-1', 3, 2 * H), item('B-1', 1, 30 * H)];

t('AC1 of this repo\'s items older than 2 hours, the one holding the most tickets is picked', pickUnblock(items, r.slug, now)?.t.key, 'A-1');
t('AC1 a production-broken item holding nothing loses to one holding more', pickUnblock([{ ...item('P-1', 0, 3 * H), broken: true }, item('M-1', 5, 3 * H)], r.slug, now)?.t.key, 'M-1');
t('AC1 on a tie, collect\'s order decides', pickUnblock([{ ...item('P-1', 2, 3 * H), broken: true }, item('M-1', 2, 9 * H)], r.slug, now)?.t.key, 'P-1');
const sync = { r, t: { key: 'base-sync' }, kind: 'base-sync', holdsAll: true, repoLevel: true, since: now - 3 * H, need: 'the base sync failed' };
t('AC1 a stuck base sync holds every ticket waiting to spawn, so it is picked', pickUnblock([item('M-1', 9, 3 * H), sync], r.slug, now)?.t.key, 'base-sync');
t('AC1 an item younger than 2 hours is never picked, however many wait behind it', pickUnblock([item('Y-1', 9, UNBLOCK_AFTER_MS - 1)], r.slug, now), null);
t('AC1 an item exactly 2 hours old is picked', pickUnblock([item('E-1', 0, UNBLOCK_AFTER_MS)], r.slug, now)?.t.key, 'E-1');
t('AC1 an item with no time it started waiting is never picked', pickUnblock([{ ...item('N-1', 2, 3 * H), since: null }], r.slug, now), null);
t('AC1 nothing old enough in this repo picks nothing', pickUnblock(items.slice(0, 2), r.slug, now), null);
const failed = (at) => ({ r, t: { key: 'F-1', state: 'failed', ...(at ? { failed: { why: 'x', at } } : {}) }, kind: 'stopped', behind: 2, since: now - 30 * H, need: 'F-1 failed' });
t('AC1 a failed ticket waits from its failure, not from when it was added', pickUnblock([failed(new Date(now - 60000).toISOString())], r.slug, now), null);
t('AC1 a ticket that failed 3 hours ago is picked', pickUnblock([failed(new Date(now - 3 * H).toISOString())], r.slug, now)?.t.key, 'F-1');
t('AC1 a failed ticket with no failure time recorded is never picked', pickUnblock([failed(null)], r.slug, now), null);
t('DS-1170 AC1 an item queued for an interactive session (a browser read) is never pushed, however long it waits',
  pickUnblock([{ ...item('Q-1', 9, 30 * H), queued: 'browser-read' }, item('M-1', 1, 3 * H)], r.slug, now)?.t.key, 'M-1');

const p = unblockPush(items[2], now);
t('AC2 the push is keyed by the item and when its wait started', p.key, `unblock:widgets:A-1:parked:${now - 2 * H}`);
t('AC2 a new park on the same ticket is a new key', unblockPush({ ...items[2], since: now - 3 * H }, now).key === p.key, false);
t('AC1 the push names the item, how many wait behind it and how long it has waited', p.text, 'Nothing is running. Answer A-1 first (3 tickets held behind it, waiting 2 h): A-1 asks which colour');
t('AC1 one ticket behind is said in the singular', unblockPush(items[3], now).text.includes('(1 ticket held behind it, waiting 30 h)'), true);
t('AC1 an item nothing waits behind says so', unblockPush(item('Z-1', 0, 4 * H), now).text.includes('(no ticket held behind it, waiting 4 h)'), true);
t('AC1 a repo-level item is not named as a ticket, and a base sync says it holds every spawn', unblockPush(sync, now).text, 'Nothing is running. Answer this first (every ticket waiting to spawn held behind it, waiting 3 h): the base sync failed');
const planFirst = { r, t: { key: 'plan-first' }, kind: 'plan-first', ticket: 'K-1', behind: 4, since: now - 3 * H, need: 'plan-first: K-1, K-2' };
t('AC1 an item carrying its ticket is named by that ticket, not by its key', unblockPush(planFirst, now).text.startsWith('Nothing is running. Answer K-1 first ('), true);
t('AC1 a failed ticket says how long since it failed', unblockPush(failed(new Date(now - 3 * H).toISOString()), now).text.includes('waiting 3 h'), true);
const long = unblockPush(item('L-1', 1, 3 * H, r, `x${'y'.repeat(400)}\nz`), now).text;
t('a long question is cut to fit a notification', long.endsWith('…') && long.length < 300, true);

console.log(fails ? `${fails} failed` : 'all passed');
process.exitCode = fails ? 1 : 0;
