// suite: notify-sender: which sender shows the supervisor's notifications, and which Settings hold back
// layer: L1
// covers: desk/bin/notify-sender.mjs
// notify-sender.mjs with a scratch notifier folder and a fake show: while Desk.app's heartbeat is fresh
// a notification goes to its outbox and the supervisor shows none; a stale, quit or dead heartbeat, or
// Settings set to "Always the supervisor", has the supervisor show it. held() keeps production always on
// and holds back a kind turned off, a muted repo and quiet hours; once Desk has gone, flushUnread shows
// what it never read, once. Runs nothing; writes a temp folder only.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const N = await import(join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'notify-sender.mjs'));
const { DEFAULT_NOTIFY, held, inQuiet, kindOf, normalizeNotify, notifierFresh, readNotifyPrefs, routeOf, send } = N;

const dir = mkdtempSync(join(tmpdir(), 'notify-sender-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const NOW = Date.parse('2026-11-28T10:01:00Z');
const beat = (b) => writeFileSync(join(dir, 'notifier.json'), JSON.stringify({ pid: 4242, at: '2026-11-28T10:00:40Z', read: 0, ...b }));
const outbox = () => { try { return readFileSync(join(dir, 'notify-outbox.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const live = (pid) => pid === 4242;
let shown = [];
const show = (title, body) => { shown.push([title, body]); return { via: 'osascript', error: null }; };
const PREFS = normalizeNotify(null);
const NOTE = { title: 'desk: studia__studia-web', body: 'SV-4021: PRODUCTION BROKEN: checkout 500s', key: 'urgent:studia__studia-web:SV-4021', route: '/inbox/studia__studia-web/SV-4021' };
const go = (prefs = PREFS) => send(NOTE, { show, prefs, dir, now: NOW, isAlive: live });

// ---- which sender -----------------------------------------------------------------------------------
beat();
t('AC1: a fresh heartbeat sends it to Desk', go(), { via: 'desk', error: null });
t('AC1: the supervisor shows nothing itself', shown.length, 0);
const [line] = outbox();
t('AC1: the outbox line carries the key, title, body, route and time', line && [line.key, line.title, line.body, line.route, line.at], [NOTE.key, NOTE.title, NOTE.body, NOTE.route, new Date(NOW).toISOString()]);

beat({ at: '2026-11-28T10:00:00Z' });
t('AC3: a heartbeat 60 s old (Desk quit at 10:00) is not fresh', notifierFresh(dir, NOW, live), false);
shown = []; go();
t('AC3: so the supervisor shows it', shown.length === 1 && outbox().length === 1, true);
beat({ quit: true });
shown = []; go();
t('AC3: a heartbeat that says Desk quit has the supervisor show it', shown.length === 1 && outbox().length === 1, true);
beat({ pid: 9999 });
shown = []; go();
t('AC3: a heartbeat whose process is gone has the supervisor show it', shown.length === 1 && outbox().length === 1, true);
beat({ at: '2026-11-28T10:05:00Z' });
t('a heartbeat from the future is not trusted', notifierFresh(dir, NOW, live), false);
writeFileSync(join(dir, 'notifier.json'), 'not json');
t('an unreadable heartbeat is not fresh', notifierFresh(dir, NOW, live), false);
t('no heartbeat at all is not fresh', notifierFresh(join(dir, 'missing'), NOW, live), false);

beat();
shown = [];
t('AC5: Always the supervisor shows it by osascript even while Desk runs', go({ ...PREFS, sender: 'supervisor' }).via, 'osascript');
t('AC5: and Desk gets none', shown.length === 1 && outbox().length === 1, true);

// ---- Settings · Notifications, as saved -------------------------------------------------------------
t('missing settings read as the defaults', readNotifyPrefs(join(dir, 'no-prefs.json')), DEFAULT_NOTIFY);
writeFileSync(join(dir, 'prefs.json'), JSON.stringify({ theme: 'dark', notifications: { off: ['refused', 'production', 'nonsense'], quiet: { from: '19:00', to: '08:00' }, muted: ['studia__studia-zendesk', 'not a slug'], sender: 'robot' } }));
t('saved settings keep only what is known, and production cannot be turned off', readNotifyPrefs(join(dir, 'prefs.json')),
  { off: ['refused'], quiet: { from: '19:00', to: '08:00' }, muted: ['studia__studia-zendesk'], sender: 'desk' });
t('quiet hours from and to the same minute are none', normalizeNotify({ quiet: { from: '09:00', to: '09:00' } }).quiet, null);
t('quiet hours not in HH:MM are none', normalizeNotify({ quiet: { from: '7pm', to: '08:00' } }).quiet, null);

// ---- what is held back --------------------------------------------------------------------------------
const at = (h, m = 0) => new Date(2026, 10, 28, h, m);
const QUIET = { ...PREFS, off: [], quiet: { from: '19:00', to: '08:00' } };
t('AC6: a refused pass with A pass is refused unchecked is held, turned off', held({ ...PREFS, off: ['refused'] }, { kind: 'refused', slug: 'acme__widgets' }, at(12)), 'turned off');
t('AC6: a refused pass with it checked shows', held({ ...PREFS, off: [] }, { kind: 'refused', slug: 'acme__widgets' }, at(12)), null);
t('AC8: a failing health check at 21:00 in quiet hours 19:00-08:00 is held', held(QUIET, { kind: 'health', slug: 'acme__widgets' }, at(21)), 'quiet hours');
t('AC8: at 07:59 it is still held', held(QUIET, { kind: 'health', slug: 'acme__widgets' }, at(7, 59)), 'quiet hours');
t('AC8: at 08:00 it shows', held(QUIET, { kind: 'health', slug: 'acme__widgets' }, at(8)), null);
t('quiet hours within one day (12:00-14:00) hold 13:00 only', [at(13), at(15)].map((d) => inQuiet({ from: '12:00', to: '14:00' }, d)), [true, false]);
t('AC9: production at 21:00 in quiet hours shows', held(QUIET, { kind: 'production', slug: 'acme__widgets' }, at(21)), null);
const MUTED = { ...PREFS, off: [], muted: ['studia__studia-zendesk'] };
t('AC10: a muted repo\'s item is held, muted', held(MUTED, { kind: 'health', slug: 'studia__studia-zendesk' }, at(12)), 'muted');
t('AC10: an item with no kind from a muted repo is held too', held(MUTED, { kind: null, slug: 'studia__studia-zendesk' }, at(12)), 'muted');
t('AC10: another repo shows', held(MUTED, { kind: 'health', slug: 'studia__studia-web' }, at(12)), null);
t('production in a muted repo still shows', held(MUTED, { kind: 'production', slug: 'studia__studia-zendesk' }, at(12)), null);
t('the check-in digest counts every repo, so the muted repo that built it does not hold it', held(MUTED, { kind: 'digest', slug: 'studia__studia-zendesk' }, at(12)), null);

// ---- kinds and routes -----------------------------------------------------------------------------------
t('kindOf reads each push key', ['urgent:a__b:X1', 'promotion:a__b:3f9c2a1:urgent', 'promotion:a__b:3f9c2a1', 'digest:2026-11-28T17:00', 'health:gh', 'the pass refused or failed: REFUSED: x', 'config-invalid:§4 Required checks', 'merge-driver', 'needs:DS-1: which copy?', 'release-failed-abc'].map(kindOf),
  ['production', 'production', null, 'digest', 'health', 'refused', 'refused', 'driver', 'needs', null]);
t('the ask to promote a production-broken fix shows in quiet hours and a mute', held({ ...MUTED, quiet: { from: '19:00', to: '08:00' } }, { kind: kindOf('promotion:studia__studia-zendesk:3f9c2a1:urgent'), slug: 'studia__studia-zendesk' }, at(21)), null);

// ---- what Desk never showed ------------------------------------------------------------------------------
const { flushUnread, TAKEN_FILE } = N;
const fdir = mkdtempSync(join(tmpdir(), 'notify-flush-'));
process.on('exit', () => rmSync(fdir, { recursive: true, force: true }));
const fbeat = (b) => writeFileSync(join(fdir, 'notifier.json'), JSON.stringify({ pid: 4242, at: '2026-11-28T10:00:40Z', read: 0, ...b }));
const flush = (over = {}) => flushUnread({ show, dir: fdir, now: () => NOW, isAlive: live, ...over });
fbeat();
send(NOTE, { show, prefs: PREFS, dir: fdir, now: NOW, isAlive: live });
send({ ...NOTE, body: 'DS-2: health check failed', key: 'health:x' }, { show, prefs: PREFS, dir: fdir, now: NOW, isAlive: live });
shown = [];
t('while Desk is the notifier the supervisor leaves its outbox alone', [flush(), shown.length], [null, 0]);
fbeat({ quit: true, read: 0 });
t('once Desk quit before reading them, the supervisor shows both in one notification', [flush(), shown], [{ count: 2, said: 'sent', error: null }, [[NOTE.title, `${NOTE.body} · DS-2: health check failed`]]]);
const outboxEnd = readFileSync(join(fdir, 'notify-outbox.jsonl')).length;
t('and records how far it took the outbox', JSON.parse(readFileSync(join(fdir, TAKEN_FILE), 'utf8')).end, outboxEnd);
shown = [];
t('the next tick shows them no more', [flush(), shown.length], [null, 0]);
writeFileSync(join(fdir, 'notify-outbox.jsonl'), `${readFileSync(join(fdir, 'notify-outbox.jsonl'), 'utf8')}${JSON.stringify({ ...NOTE, body: 'DS-3: refused' })}\n`);
fbeat({ quit: true, read: outboxEnd - 10 });
shown = [];
t('a line past both Desk\'s read and the supervisor\'s end is shown once', [flush()?.count, shown.map((s) => s[1])], [1, ['DS-3: refused']]);
writeFileSync(join(fdir, 'notify-outbox.jsonl'), `${readFileSync(join(fdir, 'notify-outbox.jsonl'), 'utf8')}${JSON.stringify({ ...NOTE, body: 'DS-4' })}\n`);
t('a notifier that fails leaves it for the next tick', [flush({ show: () => ({ via: 'osascript', error: 'timed out' }) })?.error, flush()?.count], ['timed out', 1]);
writeFileSync(join(fdir, 'notify-outbox.jsonl'), `${readFileSync(join(fdir, 'notify-outbox.jsonl'), 'utf8')}${JSON.stringify({ ...NOTE, body: 'DS-5' })}\n`);
mkdirSync(join(fdir, 'outbox-taken.lock'));
writeFileSync(join(fdir, 'outbox-taken.lock', 'pid'), `${process.pid}\n`);
shown = [];
t('another supervisor taking the outbox leaves it to that one', [flush(), shown.length], [null, 0]);
rmSync(join(fdir, 'outbox-taken.lock'), { recursive: true });
t('once it is free, the line is shown', flush()?.count, 1);
writeFileSync(join(fdir, 'notify-outbox.jsonl'), `${readFileSync(join(fdir, 'notify-outbox.jsonl'), 'utf8')}${JSON.stringify({ ...NOTE, body: 'DS-6' })}\n`);
fbeat({ quit: true, read: 0 });
let ticksRead = 0;
// Desk comes back between the first look and the one under the lock: its heartbeat is after the first clock read.
const backBetween = () => {
  ticksRead += 1;
  if (ticksRead === 1) fbeat({ at: new Date(NOW + 121_000).toISOString(), read: 0 });
  return NOW + 120_000 + (ticksRead - 1) * 2000;
};
shown = [];
t('a Desk that beats between the two checks is seen under the lock, by the clock read there', [flush({ now: backBetween }), shown.length, ticksRead], [null, 0, 2]);
rmSync(join(fdir, 'notifier.json'));

// ---- held keys --------------------------------------------------------------------------------------------
const { holdKeys, shownOnly } = N;
const many = Array.from({ length: 600 }, (_, i) => `needs:DS-${i}: q`);
const st = { notified: ['needs:old: still open', ...many], held: ['needs:old: still open', 'needs:gone: answered'] };
holdKeys(st, many);
t('a held key still outstanding stays held however many newer ones are held', [st.held.includes('needs:old: still open'), st.held.length], [true, 601]);
t('a held key no longer outstanding is dropped', st.held.includes('needs:gone: answered'), false);
t('so the old ask is still not recorded as presented', shownOnly(st, [{ key: 'needs:old: still open' }, { key: 'needs:new: shown' }]).map((p) => p.key), ['needs:new: shown']);
const fresh = { notified: [] };
holdKeys(fresh, []);
t('holding nothing on a state with none held leaves it without a held list', 'held' in fresh, false);
holdKeys(fresh, ['digest:x']);
t('a key held this tick is kept before it is recorded as told', fresh.held, ['digest:x']);
t('routeOf opens the ticket a production key names', routeOf('studia__studia-web', { key: 'urgent:studia__studia-web:SV-4021' }), '/inbox/studia__studia-web/SV-4021/parked');
t('routeOf prefers a push\'s own ticket', routeOf('acme__widgets', { key: 'digest:x', ticket: 'DS-1' }), '/inbox/acme__widgets/DS-1/parked');
t('routeOf names the push\'s own kind where it is shaped as one', [routeOf('acme__widgets', { key: 'q', ticket: 'DS-1', kind: 'triage' }), routeOf('acme__widgets', { key: 'q', ticket: 'DS-1', kind: 'handed on' })],
  ['/inbox/acme__widgets/DS-1/triage', '/inbox/acme__widgets/DS-1/parked']);
t('routeOf opens the Inbox for a push with no ticket', routeOf('acme__widgets', { key: 'digest:x' }), '/inbox');

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
