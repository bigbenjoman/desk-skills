// suite: pass: a red base's repair yields to another desk's open repair PR
// layer: L1
// covers: desk/bin/pass/repair-yield.mjs desk/bin/queue-states.mjs desk/bin/hold-until.mjs desk/bin/pass/base-gate.mjs
import { untilHeld, untilWords } from '../desk/bin/batch-state.mjs';
import { repairWaitNotes } from '../desk/bin/desk-q-model.mjs';
import { parseUntil, repairPrCond, untilMet } from '../desk/bin/hold-until.mjs';
import { decideBaseRed } from '../desk/bin/pass/base-gate.mjs';
import { namesCommit, repairKeyOf, theirRepair, waitsOnPr, yieldRepair } from '../desk/bin/pass/repair-yield.mjs';
import { applySet, newPark, parkArgs } from '../desk/bin/queue-writer.mjs';
let fails = 0;
const t = (name, got, want) => { const [g, w] = [got, want].map((x) => JSON.stringify(x)); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const RED_SHA = 'a'.repeat(40), MERGE = 'c'.repeat(40), HEAD = 'd'.repeat(40);
const SINCE = '2026-12-29T11:46:23Z', KEY = 'base-red-main-20261229114623', THEIRS = 'fix/base-red-main-20261229114256';
const red = { branch: 'main', sha: RED_SHA, since: SINCE, checks: [{ name: 'tests', sha: RED_SHA, url: null }], merges: [] };
const pr = (number, over = {}) => ({ number, head: HEAD, branch: THEIRS, body: '', url: `https://github.com/o/r/pull/${number}`, author: 'second-account', ...over });

// ---- which PR repairs the same red --------------------------------------------------------------------
t('a repair branch of the base is one, whatever its prefix; another base\'s and a ticket\'s are not',
  [THEIRS, 'base-red-main-20261229114256-2', 'fix/base-red-dev-20261229114256', 'fix/DS-1-base-red-main', null].map((b) => repairKeyOf(b, 'main')),
  ['base-red-main-20261229114256', 'base-red-main-20261229114256-2', null, null, null]);
t('a body names a commit whole or cut to seven characters or more, never shorter, nor another',
  [`red at ${RED_SHA}`, `red at \`${RED_SHA.slice(0, 7)}\`,`, `red at ${RED_SHA.slice(0, 6)}`, `red at ${'b'.repeat(9)}`, null].map((b) => namesCommit(b, [RED_SHA])), [true, true, false, false, false]);
{
  const own = { prs: new Set(['7']), branches: new Set([`fix/${KEY}`]) };
  const find = (prs, { holds = [], known = null } = {}) => theirRepair({ prs, red, own, known, contains: (_s, h) => (h === 'unread' ? null : holds.includes(h)) })?.number ?? null;
  t('AC1 its head holds the red commit', find([pr(9)], { holds: [HEAD] }), 9);
  t('AC1 or its body names it', find([pr(9, { body: `red at ${RED_SHA.slice(0, 9)}` })]), 9);
  t('neither, or a history that could not be read, is no match', [find([pr(9)]), find([pr(9, { head: 'unread' })])], [null, null]);
  t('a ticket\'s PR naming the commit is no repair, as it may name it to say the failure is not its own', find([pr(9, { branch: 'fix/DS-1-x', body: `main is red at ${RED_SHA}` })], { holds: [HEAD] }), null);
  t('this batch\'s own PR, by number or branch, is not another desk\'s', find([pr(7), pr(9, { branch: `fix/${KEY}` })], { holds: [HEAD] }), null);
  t('of two, the lower-numbered', find([pr(12), pr(9)], { holds: [HEAD] }), 9);
  t('one waited on already still counts once the base has moved past what it names', find([pr(9)], { known: 9 }), 9);
}

// ---- the step --------------------------------------------------------------------------------------------
// A pass's context over queue `q`, its writes applied as the queue writer applies them.
function world(tickets, { base_red = null, dry = false, compare = 'behind' } = {}) {
  const qx = { tickets: Object.fromEntries(tickets.map((x) => [x.key, { ...x }])), base_red };
  const said = { advanced: [], waits: [] }, killed = [], stops = [];
  const ctx = { dry, GH_REPO: 'o/r', DEFAULT_BRANCH: 'main', queue: () => qx,
    report: { advanced: said.advanced, say: (cause, line) => said.waits.push(`${cause}: ${line}`) },
    shOut: () => ({ ok: true, out: compare }),
    q: (cmd, key, ...rest) => { const row = qx.tickets[key]; if (cmd === 'set') applySet(row, rest); else { const p = parkArgs(rest); row.state = 'parked'; row.park = newPark(p.question, undefined, p.kind); } } };
  const step = (prs, { state = null, left = [], read = true, r = red } = {}) => yieldRepair(ctx, r, { openPrs: () => prs, contains: () => true, prState: () => state,
    kill: (a) => { killed.push(a.sid); return { read, left }; }, stopRow: (x) => stops.push(x.key) });
  return { qx, row: (k = KEY) => qx.tickets[k], step, said, killed, stops };
}
const row = (over = {}) => ({ key: KEY, state: 'running', session_id: 's-1', branch: `fix/${KEY}`, added_at: SINCE, admitted_by: 'base-red', ...over });

t('with no red base and nothing waiting, no PR is read', yieldRepair({ queue: () => ({ tickets: {} }), DEFAULT_BRANCH: 'main' }, null, { openPrs: () => { throw new Error('read'); } }), null);
{
  const w = world([]);
  const y = w.step([pr(3215)]);
  t('AC1 with no repair here yet, the wait names the PR, its branch and account', [y.pr, y.branch, y.author, y.url], [3215, THEIRS, 'second-account', 'https://github.com/o/r/pull/3215']);
  t('AC1 and its line says no repair starts', y.line, `No repair starts here while PR #3215 (${THEIRS}, by second-account) already repairs the red main: https://github.com/o/r/pull/3215. One starts if that PR closes unmerged, or if main fails again after it merges`);
  t('with no such PR, the repair goes on as before', world([]).step([pr(9, { branch: 'fix/DS-1' })]), null);
  t('with the open PRs unread too, as before this step', world([]).step(null), null);
}
{
  const w = world([row()]);
  w.step([pr(3215)]);
  const r = w.row();
  t('AC2 a running repair is stopped by its session and parked, its session kept', [w.killed, r.state, r.park.kind, r.session_id, r.wait_pr.pr, r.wait_pr.stopped, w.stops], [['s-1'], 'parked', 'until', 's-1', 3215, true, [KEY]]);
  t('AC2 the hold waits on that PR, not on the person', untilWords(untilHeld(r)), `held: PR #3215 (${THEIRS}, by second-account) already repairs the red main · starts once #3215 closes unmerged, or merges and the base fails again after it`);
  w.step([pr(3215)]);
  t('the next pass finds it parked and stops nothing again', [w.killed.length, w.said.advanced.length], [1, 1]);
  t('a stopped repair stays parked while its PR cannot be read', [w.step(null)?.pr, w.row().state], [3215, 'parked']);
  t('AC2 the PR merged, main red only on a run from before it: still parked', [w.step([], { state: { state: 'MERGED', mergeCommit: MERGE } })?.pr, w.row().state], [3215, 'parked']);
  t('AC2 the PR merged and main not red: still parked, for the green read to close', [w.step([], { state: { state: 'MERGED', mergeCommit: MERGE }, r: null })?.pr, w.row().state], [3215, 'parked']);
  w.step([], { state: { state: 'CLOSED' } });
  t('AC2 the PR closed unmerged: it goes on in its own session, the wait gone', [w.row().state, w.row().resume, w.row().park, w.row().held_until, w.row().wait_pr, waitsOnPr(w.row())], ['triaged', 'repair-pr', null, null, null, false]);
}
{
  const w = world([row()], { compare: 'ahead' });
  w.step([pr(3215)]);
  t('AC2 the PR merged and main failed again on a run that holds it: it goes on, told why', [w.step([], { state: { state: 'MERGED', mergeCommit: MERGE } }), w.row().state, w.row().resume_why],
    [null, 'triaged', 'desk stopped it to wait on PR #3215, another desk\'s repair of the same red; PR #3215 merged, and main failed again on a run that includes it: bring main into your branch first, then fix what still fails']);
}
{
  const w = world([row({ state: 'triaged', session_id: null })]);
  w.step([pr(3215)]);
  t('a repair waiting for a slot is parked with nothing to stop', [w.killed, w.row().state, w.row().wait_pr.stopped], [[], 'parked', false]);
  w.step([], { state: { state: 'CLOSED' } });
  t('and goes back to the queue with nothing to resume', [w.row().state, w.row().resume ?? null], ['triaged', null]);
}
{
  const w = world([row({ session_id: null, location: 'cloud', cloud: { session: 'c-1' } })]);
  w.step([pr(3215)]);
  t('a repair in a cloud session is parked with that session recorded abandoned, no process looked for',
    [w.killed, w.row().state, w.row().cloud.session, Number.isFinite(Date.parse(w.row().cloud.abandoned_at)), w.row().wait_pr.stopped], [[], 'parked', 'c-1', true, false]);
  w.step([], { state: { state: 'CLOSED' } });
  t('and starts anew once that PR closes unmerged', [w.row().state, w.row().cloud ?? null, w.row().resume ?? null], ['triaged', null, null]);
  const p = world([row({ session_id: null, location: 'cloud', draft_pr: 3220, result: { pr: 3220 }, cloud: { session: 'c-1', pr_at: SINCE, fix: { kind: 'ci' } } })]);
  p.step([pr(3215)]);
  p.step([], { state: { state: 'CLOSED' } });
  t('one with a PR of its own keeps its cloud record, its fix try no longer out', [p.row().state, p.row().cloud.session, 'fix' in p.row().cloud], ['triaged', 'c-1', false]);
}
{
  const w = world([row()]);
  w.step([pr(3215)], { left: [41] });
  t('a worker that could not be stopped runs on, and the pass says so', [w.row().state, w.said.waits.length, /pid 41 is still alive/.test(w.said.waits[0])], ['running', 1, true]);
  const u = world([row()]);
  u.step([pr(3215)], { read: false });
  t('nor is one parked whose processes could not be read', u.row().state, 'running');
}
{
  const w = world([row()], { dry: true });
  w.step([pr(3215)]);
  t('a dry run stops and writes nothing', [w.killed, w.row().state, w.said.advanced], [[], 'running', [`${KEY} (dry run): would park it, as PR #3215 (${THEIRS}, by second-account) already repairs the red main`]]);
}

// ---- both desks have a PR open: the later yields ----------------------------------------------------------
{
  const mine = (number) => pr(number, { branch: `fix/${KEY}`, author: 'me' });
  const early = world([row({ draft_pr: 3210 })]);
  t('this desk\'s PR is the earlier: it runs on', [early.step([mine(3210), pr(3215)]), early.row().state], [null, 'running']);
  const late = world([row({ draft_pr: 3220 })]);
  t('this desk\'s PR is the later: it is parked', [late.step([mine(3220), pr(3215)])?.pr, late.row().state], [3215, 'parked']);
  const done = world([row({ state: 'done', session_id: null, result: { pr: 3220 } })]);
  t('a finished repair with the later PR is left as it is, and no other starts', [done.step([mine(3220), pr(3215)])?.pr, done.row().state], [3215, 'done']);
  const asked = world([row({ state: 'parked', park: { question: 'which login?', kind: 'question' } })]);
  t('nor is one parked on a question of its own touched', [asked.step([pr(3215)])?.pr, asked.row().park.question], [3215, 'which login?']);
}

// ---- a repair kept for a flaky check yields only to a PR for that failure -------------------------------
{
  const FLAKE = 'base-red-main-20261228090000';
  const flaky = (over = {}) => row({ key: FLAKE, branch: `fix/${FLAKE}`, red_sig: ['lint||'], flaky: { base: 'main', check: 'lint' }, ...over });
  const f = world([flaky({ draft_pr: 3200 })]);
  t('with "tests" red, one kept for a flaky "lint" runs on, and its earlier PR ends no wait', [f.step([pr(3200, { branch: `fix/${FLAKE}` }), pr(3215)])?.pr, f.row(FLAKE).state, f.killed], [3215, 'running', []]);
  const same = world([flaky({ red_sig: ['tests||'], flaky: { base: 'main', check: 'tests' } })]);
  same.step([pr(3215)]);
  t('with its own check red, it is parked as any repair is', [same.row(FLAKE).state, same.row(FLAKE).wait_pr.pr], ['parked', 3215]);
  const held = { state: 'parked', session_id: 's-2', wait_pr: { pr: 3190, stopped: true } };
  const b = world([flaky(held)], { compare: 'ahead' });
  t('nor does another failure on a run holding its merged PR let it go on', [b.step([pr(3215)], { state: { state: 'MERGED', mergeCommit: MERGE } })?.pr, b.row(FLAKE).state], [3215, 'parked']);
  t('one waiting on its own failure\'s PR stays on it while another failure\'s is waited on', [b.step([pr(3215)], { state: { state: 'OPEN' } })?.pr, b.row(FLAKE).state, b.row(FLAKE).wait_pr.pr], [3215, 'parked', 3190]);
  b.step([pr(3215)], { state: { state: 'CLOSED' } });
  t('and goes on once that one closes, though the other is still open', [b.row(FLAKE).state, b.row(FLAKE).resume], ['triaged', 'repair-pr']);
}

// ---- the wait with no row here is kept on the red record ------------------------------------------------
{
  const waits = { pr: 3215, url: 'https://github.com/o/r/pull/3215', branch: THEIRS, author: 'second-account', since: '2026-12-29T12:00:00.000Z' };
  const kept = { branch: 'main', since: SINCE, waits_on: waits };
  t('AC1 the PR merged and its merge not yet tested: still waited on', world([], { base_red: kept }).step([], { state: { state: 'MERGED', mergeCommit: MERGE } })?.pr, 3215);
  t('one kept from an earlier red is not', world([], { base_red: { ...kept, since: '2026-12-28T00:00:00Z' } }).step([], { state: { state: 'OPEN' } }), null);

  const at = '2026-12-29T12:26:23.000Z';
  const decide = (over) => decideBaseRed({ recorded: null, red, known: true, line: 'L', repair: `${KEY} waits on #3215`, liveRepair: true, repairStart: null, repairWait: null, repairRows: [], at, dry: false, ...over });
  const recOf = (acts) => JSON.parse(acts.flatMap((a) => (a.type === 'set-batch' ? a.fields : [])).find((f) => f.startsWith('base_red='))?.slice('base_red='.length) ?? 'null');
  const rec = recOf(decide({ waitsOn: { ...waits, line: 'x' } }));
  t('AC1 the red record keeps which PR it waits on', rec.waits_on, waits);
  t('and drops it once it waits on none', 'waits_on' in recOf(decide({ recorded: rec, waitsOn: null, repair: KEY })), false);
  const note = (base_red) => repairWaitNotes({ repo: 'r', batch: null, q: { base_red } }, Date.parse(at)).map((n) => n.text[0][0]);
  t('AC3 desk-q\'s red-base line shows the PR waited on', note(rec), [`main has been red for 40 min. Its repair waits on PR #3215 (${THEIRS}, by second-account), already open for the same red: https://github.com/o/r/pull/3215`]);
}

// ---- the condition ----------------------------------------------------------------------------------------
{
  const c = repairPrCond('o/r', 9);
  t('the hold\'s condition reads back, and only the repair step ends it', [parseUntil(c.raw), untilMet(c)], [{ ok: true, cond: c }, false]);
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
