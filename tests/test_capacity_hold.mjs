// suite: capacity holds (queue.mjs hold --for and release; desk-q and needs-you list them as held, never as the person's)
// layer: L2
// covers: desk/bin/queue.mjs desk/bin/queue-writer.mjs desk/bin/batch-state.mjs desk/bin/pass/release-due.mjs desk/bin/desk-q-model.mjs desk/bin/needs-you.mjs
// Scratch directories only.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const S = scratch('capacity-hold-');
const QUEUE = join(S, 'queue.json');
const env = { ...process.env, HOME: S, DESK_QUEUE: QUEUE, DESK_AUTOPILOT_STATE: join(S, 'state'), DESK_CONFIG: join(S, 'none.md') };
for (const k of Object.keys(env)) if (k.startsWith('DESK_LEDGER')) delete env[k];
const run = (...args) => spawnSync(process.execPath, [join(root, 'desk/bin/queue.mjs'), ...args], { encoding: 'utf8', cwd: S, env });
const read = () => JSON.parse(readFileSync(QUEUE, 'utf8'));

const at = '2026-11-30T19:00:00.000Z';
writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: 'b', concurrency: 2, tickets: {
  // Handed off to Stage 4b by its last worker, so a release must bring it back there.
  'C-1': { key: 'C-1', state: 'triaged', handoff: 'pending', handoff_stage: '4b', branch: 'fix/c-1', updated_at: at },
  'C-2': { key: 'C-2', state: 'queued', updated_at: at },
  'R-1': { key: 'R-1', state: 'running', stage: '3/9', updated_at: at },
  'P-1': { key: 'P-1', state: 'parked', park: { question: 'which copy?', since: at, kind: 'question' }, updated_at: at },
} }));

// queue.mjs hold --for and release.
const held = run('hold', 'C-1', '--for', 'other-repo first: until its 5 ready tickets are running');
t('hold --for succeeds', held.status, 0);
const c1 = read().tickets['C-1'];
t('a capacity hold parks it as kind capacity, recording where it came from',
  [c1.state, c1.park.kind, c1.park.from, c1.park.held_for], ['parked', 'capacity', 'triaged', 'other-repo first: until its 5 ready tickets are running']);
t('its handoff stays as it was', [c1.handoff, c1.handoff_stage, c1.branch], ['pending', '4b', 'fix/c-1']);
t('a queued ticket can be held too', [run('hold', 'C-2', '--for', 'slot reserve', '--by', 'orchestrator session').status, read().tickets['C-2'].park.holder], [0, 'orchestrator session']);
t('holding again updates the reason', [run('hold', 'C-2', '--for', 'slot reserve of 3').status, read().tickets['C-2'].park.held_for, read().tickets['C-2'].park.from], [0, 'slot reserve of 3', 'queued']);
t('a running ticket is refused, nothing written', [run('hold', 'R-1', '--for', 'x').status !== 0, read().tickets['R-1'].state], [true, 'running']);
t('a ticket parked on its own question is refused', [run('hold', 'P-1', '--for', 'x').status !== 0, read().tickets['P-1'].park.kind], [true, 'question']);
t('hold --for with no reason is refused', run('hold', 'C-1', '--for').status !== 0, true);
t('requeue refuses a capacity hold, naming release', /queue\.mjs release C-1/.test(run('requeue', 'C-1').stderr), true);
t('a blocker hold refuses a capacity hold', run('hold', 'C-1', 'C-2').status !== 0, true);

const render = run('render').stdout;
t('render shows it HELD with who holds it, why, and what releases it',
  /HELD\s+C-1\s+held by the orchestrator for capacity: other-repo first: until its 5 ready tickets are running · released by queue\.mjs release C-1/.test(render), true);
t('render counts only P-1 as waiting on you', /1 ticket\(s\) waiting on you/.test(render), true);

// desk-q: a held ticket is its own state, never needs; needs-you leaves it out of the count and lists it under held.
const Q = await import('../desk/bin/desk-q-model.mjs');
const N = await import('../desk/bin/needs-you.mjs');
const q = read();
t('desk-q shows a capacity hold as held', Q.shownState(q, q.tickets['C-1']), 'held');
t('desk-q shows a question park as needs', Q.shownState(q, q.tickets['P-1']), 'needs');
t('its line names who holds it and the release', Q.holdOf(q, q.tickets['C-2']).text, 'held by orchestrator session for capacity: slot reserve of 3 · released by queue.mjs release C-2');
const rows = Object.values(q.tickets).map((x) => ({ t: x, k: Q.shownState(q, x), st: {} }));
const r = { q, rows, prs: [], stateDir: join(S, 'state'), ctx: {}, slug: 'acme__x', name: 'x', word: 'x' };
t('a held ticket is not in the needs-you rows', Q.needsRows(r).map((x) => x.t.key), ['P-1']);
const nc = N.needsCount(r);
t('desk-q\'s needs-you count is the question park alone', [nc.shown, nc.rows.map((x) => x.t.key)], [1, ['P-1']]);
const c = N.collect({ repos: [r], reads: null });
t('needs-you collects each held ticket apart, never as an item', [c.held.map((h) => h.key), c.items.some((i) => ['C-1', 'C-2'].includes(i.t.key))], [['C-1', 'C-2'], false]);
t('needs-you lists each held ticket apart, as held by the orchestrator',
  N.listText(c).split(' Held by the orchestrator: ').slice(1).map((s) => s.split(' ')[0]), ['C-1', 'C-2']);
// The ticket page never tells the person a capacity hold is theirs.
const page = Q.ticketScreen({ ...r, live: true }, 'C-2', { width: 200 }).replace(/\x1b\[[0-9;]*m/g, '');
t('the ticket page says a capacity hold is not yours, never that it needs you', [/Not yours: Held by orchestrator session for capacity/.test(page), /Needs you/.test(page)], [true, false]);

// Releasing it requeues it at its recorded stage.
const rel = run('release', 'C-1');
t('release succeeds, naming the stage it resumes at', [rel.status, /back to triaged; it resumes at Stage 4b/.test(rel.stdout)], [0, true]);
const back = read().tickets['C-1'];
t('released, it is triaged again with its handoff stage, and no park', [back.state, back.park, back.handoff, back.handoff_stage], ['triaged', null, 'pending', '4b']);
t('a queued ticket released is queued again', [run('release', 'C-2').status, read().tickets['C-2'].state], [0, 'queued']);
t('release on a ticket not held for capacity is refused', [run('release', 'P-1').status !== 0, read().tickets['P-1'].state], [true, 'parked']);

// A hold laid at admission (admit --until-release), over a ticket's blockers or a park of its own.
const B = await import('../desk/bin/batch-state.mjs');
const { readyToStart } = await import('../desk/bin/pass/shared.mjs');
const { dueRelease } = await import('../desk/bin/pass/release-due.mjs');
const triage = (key, more = {}) => {
  mkdirSync(join(S, 'state', 'triage'), { recursive: true });
  writeFileSync(join(S, 'state', 'triage', `${key}.json`), JSON.stringify({ ticket: key, type: 'Story', lane: 'A', size: 'S', files_in_scope: [], unknowns: [], blockers: [], ...more }));
};
const put = (key, fields) => { const all = read(); Object.assign(all.tickets[key], fields); writeFileSync(QUEUE, JSON.stringify(all)); };
const link = (...keys) => ({ blockers: keys.map((key) => ({ key, category: 'new', type: 'Story', summary: 'x' })) });
triage('U-1'); triage('U-2', link('U-1', 'O-9')); triage('U-3', { lane: 'C', lane_reason: 'needs a plan' });
const u1 = run('admit', 'U-1', '--by', 'ben', '--until-release');
t('admit --until-release says what ends the hold', /admitted U-1 by ben: held until queue\.mjs release U-1/.test(u1.stdout), true);
run('admit', 'U-2', '--by', 'ben', '--hold', 'U-1', '--hold-outside', 'O-9', '--until-release');
run('admit', 'U-3', '--by', 'ben', '--until-release');
const U = (key) => read().tickets[key];
t('AC1 none of them may start', ['U-1', 'U-2', 'U-3'].map((k) => readyToStart(U(k))), [false, false, false]);
t('AC1 a lane C one is not offered to a planning session either', [B.planFirst(U('U-3')), B.planFirst({ ...U('U-3'), park: U('U-3').park.own })], [false, true]);
t('AC1 requeue refuses it, naming the release', /queue\.mjs release U-1/.test(run('requeue', 'U-1').stderr), true);
const before = JSON.stringify(read());
t('AC1 a set that would start it, or a park, is refused and writes nothing',
  [['set', 'U-1', 'state=triaged', 'park=null', 'held_by=null'], ['set', 'U-1', 'park=null'], ['park', 'U-1', 'which copy?']].map((a) => run(...a).status !== 0).concat(JSON.stringify(read()) === before), [true, true, true, true]);
t('AC3 admitting it again is refused, its one record unchanged', [run('admit', 'U-2', '--by', 'ben').status !== 0, JSON.stringify(read()) === before], [true, true]);
t('its line names the hold and the blockers under it', B.capacityText(U('U-2')),
  'held by ben until released: admitted for later work, with nothing to start before its release · released by queue.mjs release U-2, then held behind U-1, O-9');
t('the cycle check sees the blockers it keeps', [...B.heldBehindOf(read(), 'U-1')], ['U-2']);
// Rolled back, an older desk reads the record by its state, park kind and held_by: a plain capacity hold
// with no blocker, which it releases on nothing but queue.mjs release.
t('AC2 the record reads as a plain capacity hold with no blocker to lift it by, so a rollback leaves it held',
  [U('U-2').state, U('U-2').park.kind, U('U-2').park.question.startsWith('held for capacity'), U('U-2').held_by, 'held_outside' in U('U-2')], ['parked', 'capacity', true, null, false]);
t('AC2 nor is a capacity hold with merged blockers in held_by ever due', [true, false].map((live) => dueRelease({ ...U('U-2'), held_by: 'U-1' }, live, () => true)), [null, null]);
// Released, it goes back behind the blockers still to merge, and only those.
t('released with blockers to merge, it is held behind them', [run('release', 'U-2').status, U('U-2').state, U('U-2').park.kind, U('U-2').held_by, U('U-2').held_outside], [0, 'parked', 'hold', 'U-1|O-9', 'O-9']);
t('what waits behind a ticket on hold waits on it, and is never stuck', B.waitingOnPark({ tickets: { ...read().tickets, 'U-2': { ...U('U-2'), held_by: 'U-1' } } }, { ...U('U-2'), held_by: 'U-1' }), ['U-1']);
triage('U-4', link('U-1'));
run('admit', 'U-4', '--by', 'ben', '--hold', 'U-1', '--until-release');
put('U-1', { state: 'done', park: null, result: { pr: 4 }, merged_at: at });
t('AC2 its blocker merged, it is still on hold', [U('U-4').state, U('U-4').park.kind, readyToStart(U('U-4'))], ['parked', 'capacity', false]);
t('released once its blocker merged, it is ready to start', [run('release', 'U-4').status, U('U-4').state, U('U-4').held_by, readyToStart(U('U-4'))], [0, 'triaged', null, true]);
t('released, one with a park of its own is back on that park', [run('release', 'U-3').status, U('U-3').state, /^lane C/.test(U('U-3').park.question)], [0, 'parked', true]);

// The person's step it waits on, Done and dropped from the batch, never merges: its hold is one outside the
// batch from then on, which the pass lifts once Jira has the step Done, so the release must not lose that.
triage('U-5'); triage('U-6', link('U-5'));
run('admit', 'U-5', '--by', 'ben');
run('admit', 'U-6', '--by', 'ben', '--hold', 'U-5', '--until-release');
put('U-5', { state: 'parked', park: { question: "the person's step: labelled ben-step (config §4 Person-step labels), so no worker can do it", kind: 'person-step', since: at } });
t('a dropped person\'s step is kept in the hold as one outside the batch', [run('drop', 'U-5').status, U('U-6').state, U('U-6').park.kind, U('U-6').park.held_outside, 'held_outside' in U('U-6')], [0, 'parked', 'capacity', 'U-5', false]);
t('so its release leaves it on a hold the pass can lift', [run('release', 'U-6').status, U('U-6').park.kind, U('U-6').held_by, U('U-6').held_outside], [0, 'hold', 'U-5', 'U-5']);

rmSync(S, { recursive: true, force: true });
if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
