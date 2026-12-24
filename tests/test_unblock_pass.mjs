// suite: unblock pass (DS-1810: what it would do about each root, once each; DS-1130: the item that frees the most, pushed while nothing runs)
// layer: L2
// The CLI runs over fixture queues under a throwaway HOME, DESK_HOME and config root. Nothing touches your
// real ~/.claude or state.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const T = scratch('unblock-pass-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'deskhome');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
for (const k of ['DESK_CONFIG', 'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_BATCH', 'DESK_STATE', 'DESK_SLUG']) delete process.env[k];
const { idlePasses, passLimits, passMode, pickUnblock, unblockPush, UNBLOCK_AFTER_MS, wouldDo } = await import('../desk/bin/unblock-pass.mjs');
const { ROWS } = await import('../desk/bin/config-schema.mjs');
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// ---- DS-1810: when it looks, and at what ---------------------------------------------------------
{
  const NOW = Date.parse('2026-12-20T14:00:00.000Z'), HOUR = 3600000;
  const LIMITS = { idlePasses: 2, heldTickets: 3, heldHours: 4 };
  const at = (...running) => running.map((n, i) => ({ at: NOW - (running.length - i) * 180000, running: n }));
  const root = (key, startable, hours, extra = {}) => ({ id: `t:${key}`, kind: 'ticket', key, label: key, batch: null, action: `answer ${key}`, act: null, who: 'Sam Person', authority: 'person:Sam Person',
    desk_may_act: 'no', frees: { startable: Array.from({ length: startable }, (_, i) => `${key}-H${i}`), closes: [key] }, since: new Date(NOW - hours * HOUR).toISOString(), dead: null, state: 'parked', question: 'Which?', ...extra });
  const would = (roots, { busy = false, passes = [at(0, 0)], limits = LIMITS, items = [{}] } = {}) => wouldDo({ repo: { roots, items }, busy, passes, limits, now: NOW });
  const said = (...a) => { const { entries } = would(...a); return entries.map((e) => `${e.trigger} ${e.key}`); };

  t('DS-1810 AC1 no worker for 2 passes and a ticket parked: every root is taken', said([root('A', 0, 1), root('B', 1, 1)]), ['idle A', 'idle B']);
  t('DS-1810 AC1 negative control: after one such pass, nothing', said([root('A', 0, 1)], { passes: [at(1, 0)] }), []);
  t('DS-1810 AC1 nor with nothing blocked', said([root('A', 0, 1)], { items: [] }), []);
  t('DS-1810 AC1 the number of passes is the row\'s', [2, 3].map((n) => said([root('A', 0, 1)], { passes: [at(1, 0, 0)], limits: { ...LIMITS, idlePasses: n } }).length), [1, 0]);
  t('DS-1810 a root put off, never to clear, or with a worker on it is left out', said([root('A', 0, 1, { dead: { why: 'put off' } }), root('B', 0, 1, { state: 'running' }), root('C', 0, 1)]), ['idle C']);
  t('DS-1810 AC2 a root holding 3 startable tickets for over 4 h sets it off while a worker runs', said([root('A', 3, 4.1), root('B', 0, 1)], { busy: true }), ['held A', 'held B']);
  t('DS-1810 AC2 negative control: not at 2 tickets, at 4 h exactly, or with no time it began', [root('A', 2, 9), root('A', 3, 4), root('A', 3, 9, { since: null })].map((r) => said([r], { busy: true }).length), [0, 0, 0]);
  t('DS-1810 AC2 nor by a root put off or one a worker is on', [{ dead: { why: 'put off' } }, { state: 'running' }].map((x) => said([root('A', 5, 9, x), root('B', 0, 1)], { busy: true }).length), [0, 0]);
  t('DS-1810 AC2 both limits are the rows\'', [{ heldTickets: 5 }, { heldHours: 10 }].map((l) => said([root('A', 4, 9)], { busy: true, limits: { ...LIMITS, ...l } }).length), [0, 0]);

  t('two batches passed in one round are one pass', idlePasses([at(0), at(0)]), 1);
  t('passes made while another batch\'s worker ran do not count', idlePasses([[{ at: 1, running: 0 }, { at: 3, running: 0 }, { at: 5, running: 0 }], [{ at: 2, running: 1 }, { at: 4, running: 0 }]]), 1);
  t('nor do those before a batch\'s last pass, when it ran a worker then and has made none since', idlePasses([[{ at: 1, running: 0 }, { at: 3, running: 0 }], [{ at: 4, running: 1 }]]), 0);
  t('nor those before a step last saw a worker', [idlePasses([[{ at: 1, running: 0 }, { at: 3, running: 0 }, { at: 5, running: 0 }]], 2), idlePasses([[{ at: 1, running: 0 }]], 2)], [2, 0]);
  t('no pass at all is none', [idlePasses([]), idlePasses([[]])], [0, 0]);

  const inputs = (r) => would([r]).entries[0].inputs, base = root('A', 1, 1);
  t('DS-1810 AC5 the inputs change with the action, whose it is and the question, not with what waits or its age',
    [{ action: 'x' }, { authority: 'desk-auto' }, { question: 'Other?' }, { frees: { startable: [], closes: [] } }, { since: null }].map((x) => inputs({ ...base, ...x }) === inputs(base)), [false, false, false, true, true]);

  t('DS-1810 AC3 the row reads off, report and on, and anything else as unset', ['off', 'Report', 'on', null, 'shadow'].map(passMode), ['off', 'report', 'on', null, null]);
  const rows = Object.fromEntries(ROWS.filter((r) => r.id.startsWith('unblock-')).map((r) => [r.id, r.default]));
  t('DS-1810 AC4 an unset limit, or one that is no number, is the schema\'s default', [passLimits(() => null), passLimits(() => 'soon')], Array(2).fill({ idlePasses: Number(rows['unblock-idle-passes']), heldTickets: Number(rows['unblock-held-tickets']), heldHours: Number(rows['unblock-held-hours']) }));
  t('DS-1810 AC4 a set limit is read', passLimits((id) => ({ 'unblock-idle-passes': '5', 'unblock-held-tickets': '7', 'unblock-held-hours': '1.5' })[id]), { idlePasses: 5, heldTickets: 7, heldHours: 1.5 });
}
// AC4: /desk-setup asks every §3b row of the template, its Recommended value first.
{
  const rec = Object.fromEntries(readFileSync(join(HERE, '..', 'desk-config.md'), 'utf8').split('\n').filter((l) => l.startsWith('| Unblock pass')).map((l) => l.split('|').slice(1, 3).map((c) => c.trim())));
  t('DS-1810 AC4 the template recommends report, and asks each threshold as a row', rec, { 'Unblock pass': '`report`', 'Unblock pass: idle passes': '`2`', 'Unblock pass: tickets held': '`3`', 'Unblock pass: hours held': '`4`' });
}

// ---- DS-1810: the CLI over a repo's own queue, passes and config ---------------------------------
{
  const SLUG = 'acme__shop', now = Date.now(), ago = (h) => new Date(now - h * 3600000).toISOString();
  const queueDir = join(process.env.DESK_HOME, 'repos', SLUG), state = join(process.env.HOME, '.desk-autopilot', SLUG), conf = join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG);
  for (const d of [queueDir, state, conf, join(T, 'repo')]) mkdirSync(d, { recursive: true });
  const row = (v, more = '') => writeFileSync(join(conf, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/shop\` |\n\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n${v ? `| Unblock pass | \`report\` | \`${v}\` |\n` : ''}${more}`);
  const queue = (question) => writeFileSync(join(queueDir, 'queue.json'), JSON.stringify({ version: 1, batch: 'b1', tickets: {
    'Q-1': { key: 'Q-1', state: 'parked', added_at: ago(9), park: { question, since: ago(5) } },
    ...Object.fromEntries(['H-1', 'H-2', 'H-3'].map((k) => [k, { key: k, state: 'parked', added_at: ago(9), held_by: 'Q-1', park: { question: 'held by orchestrator: blocked by Q-1 — starts once their PRs merge', since: ago(5) } }])),
  } }));
  const passes = (...running) => writeFileSync(join(state, 'passes.jsonl'), running.map((n, i) => `${JSON.stringify({ at: new Date(now - (running.length - i) * 180000).toISOString(), running: n })}\n`).join(''));
  const run = (...args) => {
    const r = spawnSync(process.execPath, [join(HERE, '..', 'desk', 'bin', 'unblock-pass.mjs'), ...args], { cwd: join(T, 'repo'), encoding: 'utf8', env: { ...process.env, DESK_REPO_OVERRIDE: 'acme/shop' } });
    try { return JSON.parse(r.stdout); } catch { return { status: r.status, out: `${r.stdout}${r.stderr}` }; }
  };
  const file = join(state, 'unblock-ledger.jsonl');
  const ledger = () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

  queue('Which colour?'); passes(1, 0, 0);
  for (const v of ['off', null]) {
    row(v);
    t(`DS-1810 AC3 with the row ${v ?? 'unset'}, it says and keeps nothing`, [run('step'), run('step', '--busy'), existsSync(file)], [{ lines: [] }, { lines: [] }, false]);
  }
  t('an unset row still pushes the item that frees the most, as before the row existed', run('push').push?.text.startsWith('Nothing is running. Answer Q-1 first (3 tickets held behind it, waiting 5 h): '), true);
  row('off');
  t('DS-1810 AC3 with the row off, that push stops too', run('push'), { push: null });

  row('report');
  const first = run('step');
  t('DS-1810 AC1 it logs one would do line for the root', [first.lines?.length, first.lines?.[0], /^would do: ask .+ to answer Q-1: lets 4 start \(.*Q-1.*\), standing 5 h$/.test(first.lines?.[1])], [2, 'no worker for 2 pass(es), 4 ticket(s) blocked (report, nothing done)', true]);
  t('DS-1810 and one ledger line', ledger().map((e) => [e.mode, e.trigger, e.key, e.desk_may_act, [...e.frees.startable].sort()]), [['report', 'idle', 'Q-1', 'no', ['H-1', 'H-2', 'H-3', 'Q-1']]]);
  t('DS-1810 AC5 the next tick logs nothing, whichever condition sets it off', [run('step'), run('step', '--busy'), ledger().length], [{ lines: [] }, { lines: [] }, 1]);
  queue('Which colour, now the logo is blue?');
  const again = run('step', '--busy');
  t('DS-1810 AC2, AC5 a new question on that root is logged again, with a worker running', [again.lines?.[0], ledger().map((e) => e.trigger)], ['Q-1 has held 4 ticket(s) that could start for 5 h (report, nothing done)', ['idle', 'held']]);
  // That step saw a worker, one a pass's own count may leave out (a cloud session, a base fix).
  const busyFile = join(state, 'unblock-busy.json');
  row('report', '| Unblock pass: tickets held | `3` | `9` |\n');
  queue('Which font?');
  t('DS-1810 AC1 passes made before a step last saw a worker do not count', run('step'), { lines: [] });
  writeFileSync(busyFile, JSON.stringify({ at: ago(1) }));
  t('DS-1810 AC1 and those made since do', run('step').lines?.[0], 'no worker for 2 pass(es), 4 ticket(s) blocked (report, nothing done)');
  const broken = join(queueDir, 'batches', 'b2', 'queue.json'), kept = ledger().length;
  mkdirSync(dirname(broken), { recursive: true });
  writeFileSync(broken, '{');
  queue('Which paper?');
  const unread = run('step');
  t('a queue of the repo\'s that cannot be read is named, and nothing is said of its roots', [unread.lines?.length, unread.lines?.[0].startsWith(`nothing said of the repo's roots, as a queue could not be read: ${broken}: `), ledger().length], [1, true, kept]);
  t('and a worker may run there, so the passes are counted afresh', Date.parse(JSON.parse(readFileSync(busyFile, 'utf8')).at) >= now, true);
  rmSync(dirname(broken), { recursive: true });
  writeFileSync(busyFile, JSON.stringify({ at: ago(1) }));
  row('on');
  queue('Which size?');
  t('at on it logs as at report, and does nothing else', [run('step').lines?.[0], ledger().at(-1).mode, JSON.parse(readFileSync(join(queueDir, 'queue.json'), 'utf8')).tickets['Q-1'].state], ['no worker for 2 pass(es), 4 ticket(s) blocked (on, nothing done)', 'on', 'parked']);
  row('report', '| Unblock pass: tickets held | `3` | `9` |\n| Unblock pass: idle passes | `2` | `3` |\n');
  queue('Which weight?');
  t('DS-1810 AC4 the thresholds are read from their rows', [run('step'), run('step', '--busy')], [{ lines: [] }, { lines: [] }]);
  t('a command it does not have is a usage error', run('nope').status, 2);
}

// ---- DS-1130: the one item pushed ----------------------------------------------------------------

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
