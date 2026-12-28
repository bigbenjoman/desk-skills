// suite: asks (what a session handed the person; an ask whose tickets are all finished waits on nothing)
// layer: L1
// covers: desk/bin/asks.mjs
import { scratch } from './scratch.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
process.env.HOME = scratch('asks-home-');
const { addAsk, readAsks, rewordAsk, pruneAsks, settleAdmitted, answerAsk, answerOf, dueAsks, isDue, unlogged, markLogged, removeAsk, reviseDrift, settledNow } = await import('../desk/bin/asks.mjs');
const { batchPaths } = await import('../desk/bin/desk-env.mjs');
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const dir = scratch('asks-');
{
  addAsk(dir, 'admit DS-1 DS-2 once the person says admit', Date.now(), { until: ['DS-1', 'DS-2'] });
  addAsk(dir, 'admit DS-1 and DS-3 once the person says admit', Date.now(), { until: ['DS-1', 'DS-3'] });
  addAsk(dir, 'admit DS-1 and X-9 once the person says admit', Date.now(), { until: ['DS-1', 'X-9'] });
  addAsk(dir, 'run the backfill once DS-1 merges');
  const tickets = { 'DS-1': 'merged', 'DS-2': 'done', 'DS-3': 'running' };
  const opts = { known: (k) => k in tickets, finished: (k) => ['merged', 'done'].includes(tickets[k]) };
  const gone = pruneAsks(dir, opts);
  t('#1341 an ask recorded as a wait on tickets, every one merged or done, is dropped, naming them', JSON.stringify(gone), JSON.stringify([{ id: 1, text: 'admit DS-1 DS-2 once the person says admit', keys: ['DS-1', 'DS-2'] }]));
  t('#1341 a wait on a ticket still open, or one the queue does not know, stays', JSON.stringify(readAsks(dir).filter((a) => a.until).map((a) => a.id)), '[2,3]');
  t('#1341 a step the person owes that only names a finished ticket (no --until) is never dropped', readAsks(dir).some((a) => a.text === 'run the backfill once DS-1 merges'), true);
  t('#1341 with nothing stale, nothing is dropped', pruneAsks(dir, opts).length, 0);
  const again = addAsk(dir, 'run the backfill once DS-1 merges', Date.now(), { until: ['DS-3'] });
  t('#1341 asked again with --until, the ask keeps the new list and says so', `${again.added} ${again.until?.join()} ${readAsks(dir).find((a) => a.id === again.id)?.until?.join()}`, 'false DS-3 DS-3');
  const bare = addAsk(dir, 'run the backfill once DS-1 merges');
  t('#1341 asked again with no --until, the kept list stands', `${bare.until?.join()} ${readAsks(dir).find((a) => a.id === bare.id)?.until?.join()}`, 'DS-3 DS-3');
}

{
  const on = scratch('asks-');
  addAsk(on, 'move DS-4 to Done');
  addAsk(on, 'move DS-4 to Done', Date.now(), { on: 'DS-4' });
  addAsk(on, 'merge #5', Date.now(), { on: 'DS-5', hold: 'merge hold: x — `a/**`' });
  addAsk(on, 'merge #6', Date.now(), { hold: 'merge hold: x — `a/**`' });
  t('DS-1861 AC2 an ask keeps the ticket whose step it is, set when asked again, and its hold only with one', JSON.stringify(readAsks(on).map((a) => [a.on ?? null, a.hold ?? null])), JSON.stringify([['DS-4', null], ['DS-5', 'merge hold: x — `a/**`'], [null, null]]));
}

const raced = scratch('asks-');
{
  addAsk(raced, 'say whether to admit DS-1', Date.now(), { until: ['DS-1'] });
  const status = { 'DS-1': 'merged', 'DS-3': 'running' };
  let asked = false;
  // The ask is asked again, now on an open ticket, after the pass read it as spent but before it locks.
  const finished = (k) => { if (!asked) { asked = true; addAsk(raced, 'say whether to admit DS-1', Date.now(), { until: ['DS-3'] }); } return status[k] === 'merged'; };
  const gone = pruneAsks(raced, { known: (k) => k in status, finished });
  t('#1341 an ask asked again on an open ticket while a pass prunes is kept', `${gone.length} ${readAsks(raced).map((a) => a.until.join()).join()}`, '0 DS-3');
}

const adm = scratch('asks-');
{
  addAsk(adm, 'start /desk-autopilot DS-1 in a session', Date.now(), { until: ['DS-1'], settles: 'admit' });
  addAsk(adm, 'start /desk-autopilot DS-1 DS-2 in a session', Date.now(), { until: ['DS-1', 'DS-2'], settles: 'admit' });
  addAsk(adm, 'merge DS-1 once it is green', Date.now(), { until: ['DS-1'] });
  const gone = settleAdmitted(adm, (k) => k === 'DS-1');
  t('#1359 an ask its admission settles is dropped once every ticket it waits on is admitted', JSON.stringify(gone), JSON.stringify([{ id: 1, text: 'start /desk-autopilot DS-1 in a session', keys: ['DS-1'] }]));
  t('#1359 one with a ticket not yet admitted, or a wait on its merge, stays', readAsks(adm).map((a) => a.id).join(), '2,3');
}

const rew = scratch('asks-');
{
  const { id } = addAsk(rew, 'DS-1, DS-2 wait', Date.now(), { until: ['DS-1', 'DS-2'], settles: 'admit' });
  t('DS-1996 AC8 an ask takes new words and a shorter wait under its id', `${rewordAsk(rew, id, { text: 'DS-2 waits', until: ['DS-2'], from: ['DS-2', 'DS-1'] })} ${JSON.stringify(readAsks(rew).map((a) => [a.id, a.text, a.until, a.settles]))}`,
    `true ${JSON.stringify([[id, 'DS-2 waits', ['DS-2'], 'admit']])}`);
  t('DS-1996 one asked again on another wait since is left alone', `${rewordAsk(rew, id, { text: 'x', until: [], from: ['DS-1', 'DS-2'] })} ${readAsks(rew)[0].text}`, 'false DS-2 waits');
}

// A choice: its options and recommendation kept, due at its deadline, answered once.
const ch = scratch('asks-');
{
  const by = '2026-11-24T17:00:00.000Z';
  const r = addAsk(ch, 'Merge PR #12 now, or hold it?', Date.parse('2026-11-24T10:00:00Z'), { choice: { options: ['merge', 'hold'], recommended: 'merge', apply_by: by } });
  addAsk(ch, 'Upgrade the plan?', Date.now(), { choice: { options: ['upgrade', 'stay'], recommended: 'upgrade', never_default: 'a money call' } });
  addAsk(ch, 'Which name?', Date.now(), { choice: { options: ['alpha', 'beta'] } });
  t('#1366 a choice keeps its options, recommendation and deadline', JSON.stringify([r.ask.options, r.ask.recommended, r.ask.apply_by]), JSON.stringify([['merge', 'hold'], 'merge', by]));
  t('#1366 only one with a recommendation, a deadline passed and no never-default is due', JSON.stringify(dueAsks(ch, Date.parse('2026-11-24T17:00:01Z')).map((a) => a.id)), '[1]');
  t('#1366 before its deadline, it is not', isDue(readAsks(ch)[0], Date.parse('2026-11-24T16:59:00Z')), false);
  let offOption = null;
  try { answerAsk(ch, 3, { chose: 'gamma, or whichever' }); } catch (e) { offOption = e.message; }
  t('DS-1521 a choice ask refuses an answer that is not one of its options, and stays open', `${offOption} ${readAsks(ch).some((x) => x.id === 3)}`, '"gamma, or whichever" is not one of its options (alpha, beta) true');
  t('#1366 a due answer is refused before its deadline', answerAsk(ch, 1, { chose: 'merge', by: 'default', at: Date.parse('2026-11-24T16:00:00Z'), due: true }), null);
  const a = answerAsk(ch, 1, { chose: 'merge', by: 'default', at: Date.parse('2026-11-24T17:00:01Z'), due: true });
  t('#1366 answered by default, it leaves the list and its answer is kept', JSON.stringify([a.chose, a.by, readAsks(ch).map((x) => x.id), answerOf(ch, 1)?.chose]), JSON.stringify(['merge', 'default', [2, 3], 'merge']));
  t('#1366 an answered ask cannot be answered again', answerAsk(ch, 1, { chose: 'hold' }), null);
  t('#1366 one applied by default stays unlogged until its decision is logged, so a pass whose log write failed retries it', JSON.stringify(unlogged(ch).map((x) => x.id)), '[1]');
  {
    const many = scratch('asks-many-');
    const first = addAsk(many, 'Keep the flag on?', 0, { choice: { options: ['on', 'off'], recommended: 'on', apply_by: '2026-11-24T17:00:00.000Z' } }).ask;
    answerAsk(many, first.id, { chose: 'on', by: 'default', at: Date.parse('2026-11-24T17:00:01Z'), due: true });
    for (let i = 0; i < 60; i++) { const x = addAsk(many, `ask ${i}`, 0).ask; answerAsk(many, x.id, { chose: 'done' }); }
    t('#1366 a default not yet logged outlasts the answers kept', JSON.stringify([unlogged(many).map((x) => x.id), JSON.parse(readFileSync(join(many, 'asks.json'), 'utf8')).answered.length]), JSON.stringify([[first.id], 51]));
  }
  markLogged(ch, 1);
  t('#1366 marked logged, it is not retried', JSON.stringify([unlogged(ch).length, answerOf(ch, 1)?.chose]), JSON.stringify([0, 'merge']));
}

// A config-drift ask that names several repos settles each one's rows, and only those, in that repo's file.
{
  const at = (slug) => batchPaths(slug).state;
  const row_text = { '§3 a': 'text a', '§4 "B"': 'text b' };
  const { id } = addAsk(at('ask__one'), 'config drift: two repos', Date.now(), { settles: 'drift', rows: Object.keys(row_text), rowText: row_text, repos: { ask__one: ['§3 a'], ask__two: ['§3 a', '§4 "B"'] } });
  const a = answerAsk(at('ask__one'), id, { chose: 'leave it' });
  t('DS-1998 AC4 the answer settles each named repo\'s rows in its own file', JSON.stringify([a.chose, settledNow(at('ask__one')), settledNow(at('ask__two')), readAsks(at('ask__one')).length]),
    JSON.stringify(['leave it', { '§3 a': 'text a' }, row_text, 0]));
  const done = addAsk(at('ask__one'), 'config drift: done', Date.now(), { settles: 'drift', rows: ['§3 c'], rowText: { '§3 c': 'text c' }, repos: { ask__one: ['§3 c'], ask__two: ['§3 c'] } });
  t('DS-1998 AC4 done settles each named repo\'s rows too', JSON.stringify([removeAsk(at('ask__one'), done.id), ...['ask__one', 'ask__two'].map((s) => settledNow(at(s))['§3 c'])]), '[true,"text c","text c"]');
  t('DS-1998 a revised drift ask keeps its id, and one no longer there is not added back', JSON.stringify([reviseDrift(at('ask__one'), id, { text: 'x', rows: ['§3 a'] }), readAsks(at('ask__one')).length]), '[false,0]');
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
