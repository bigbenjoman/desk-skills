// suite: capacity holds (queue.mjs hold --for and release; desk-q and needs-you list them as held, never as the person's)
// layer: L2
// covers: desk/bin/queue.mjs desk/bin/queue-writer.mjs desk/bin/batch-state.mjs desk/bin/desk-q-model.mjs desk/bin/needs-you.mjs
// Scratch directories only.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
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

rmSync(S, { recursive: true, force: true });
if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
