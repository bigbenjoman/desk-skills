// suite: pass metrics (one line per pass, the collision warning over a series of lines)
// layer: L1
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { busyReason, heldBy, heldCounts, collisionStep, warningText, appendMetrics, readWarnings, readQueueMoves, metricsPath, STREAK_PASSES, parseSetupSteps, setupMedians, setupMediansText, repoStates, phaseClock, slowestPhases, phasesLines, callName, keepProgress, killedLine, latestLine, recentTimes, RECENT_PASSES, slotsFull } from '../desk/bin/pass-metrics.mjs';
import { checkin } from '../desk/bin/digest.mjs';
import { archivePath } from '../desk/bin/queue-store.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// A pass's line: `c` tickets held on a collision, `r` of 8 slots running.
const collisions = [{ key: 'H-1', with: ['R-1'], files: ['src/a.ts'] }];
const line = (c, r) => ({ at: '2026-11-16T10:00:00.000Z', running: r, concurrency: 8, held: heldCounts({ collision: c }), collisions: c ? collisions : [] });
// Folds a series of lines, as passes do through the queue's `pass` record: the passes that warned.
const run = (series, from = {}) => {
  let prev = from;
  const warned = [];
  series.forEach((l, i) => { const s = collisionStep(prev, l); if (s.warn) warned.push(i + 1); prev = s; });
  return { warned, last: prev };
};
const idle = line(1, 1);

t('AC4 nine passes in a row give no warning', run(Array(9).fill(idle)).warned.length, 0);
t('AC4 the 10th pass in a row gives the warning', run(Array(10).fill(idle)).warned.join(','), String(STREAK_PASSES));
t('AC4 the warning names the held tickets and the files holding them', warningText(idle, 10),
  '10 passes in a row held tickets on a collision while 1 of 8 worker slots ran: H-1 (behind R-1 on src/a.ts)');
t('AC5 the condition holding for 25 passes warns once', run(Array(25).fill(idle)).warned.join(','), '10');
t('AC6 a clear pass restarts the count from one', run([...Array(9).fill(idle), line(0, 1), ...Array(9).fill(idle)]).warned.length, 0);
t('AC6 and after the clear pass, the 10th in a row warns', run([...Array(9).fill(idle), line(0, 1), ...Array(10).fill(idle)]).warned.join(','), '20');
t('AC5/AC6 a warned streak that clears and holds again warns again', run([...Array(12).fill(idle), line(1, 2), ...Array(10).fill(idle)]).warned.join(','), '10,23');
t('2 of 8 running is 25%, not fewer: the condition does not hold', run(Array(10).fill(line(1, 2))).warned.length, 0);
t('no collision hold: the condition does not hold', run(Array(10).fill(line(0, 0))).warned.length, 0);
t('a batch at concurrency 0 is paused, never warned', run(Array(10).fill({ ...idle, concurrency: 0 })).warned.length, 0);
t('a warning whose line was not written is given on the next pass', collisionStep({ streak: 10, warned: false }, idle).warn, true);
t('AC2 tickets held for memory count under memory, not collision', JSON.stringify(heldCounts({ collision: 0, unspawned: 3, why: 'memory' })), '{"collision":0,"memory":3,"lock":0,"usage":0,"priority":0,"worktree":0,"preview-build":0}');
t('a ticket left unspawned by full slots counts under no reason', JSON.stringify(heldCounts({ collision: 1, unspawned: 2, why: null })), '{"collision":1,"memory":0,"lock":0,"usage":0,"priority":0,"worktree":0,"preview-build":0}');
// DS-1181 AC4: a ticket the spawn loop held behind a higher priority is recorded as priority, never slots.
t('DS-1181 AC4 held counts a priority hold under priority', JSON.stringify(heldCounts({ collision: 0, unspawned: 1, why: 'memory', priority: 2 })),
  '{"collision":0,"memory":1,"lock":0,"usage":0,"priority":2,"worktree":0,"preview-build":0}');
// An eligible ticket its worktree held is recorded with that cause, never as slots.
t('DS-1705 AC1 a worktree in use is its cause', busyReason('step'), 'worktree');
t('DS-1705 AC2 a push waiting on the preview-build slots is preview-build', busyReason('slot'), 'preview-build');
t('DS-1705 AC1/AC2 held_by records each busy ticket under its cause and the rest under slots',
  JSON.stringify(heldBy({ unspawned: ['W-1', 'P-1', 'S-1'], busy: { 'W-1': 'step', 'P-1': 'slot' } })), '{"W-1":"worktree","P-1":"preview-build","S-1":"slots"}');
t('DS-1705 AC3 with no busy ticket, one left by the spent budget is still slots', JSON.stringify(heldBy({ unspawned: ['S-1'] })), '{"S-1":"slots"}');
t('DS-1705 held counts each busy ticket under its cause',
  JSON.stringify(heldCounts({ unspawned: 1, why: 'memory', busy: ['step', 'slot', 'grant'] })), '{"collision":0,"memory":1,"lock":0,"usage":0,"priority":0,"worktree":2,"preview-build":1}');
t('DS-1181 AC4 held_by records priority for a priority-held ticket and slots for the rest',
  JSON.stringify(heldBy({ unspawned: ['LO', 'S-1'], priority: ['LO'] })), '{"LO":"priority","S-1":"slots"}');
t('DS-1181 AC4 a priority hold outranks the pass\'s memory hold, and a collision or archive wait outranks it',
  JSON.stringify(heldBy({ unspawned: ['LO', 'M-1', 'C-1', 'A-1'], priority: ['LO', 'C-1', 'A-1'], collisions: ['C-1'], archive: ['A-1'], why: 'memory' })),
  '{"LO":"priority","M-1":"memory","C-1":"collision","A-1":"archive"}');
t('DS-1181 AC4 a `why` of priority is no reason for the others', JSON.stringify(heldBy({ unspawned: ['S-1'], why: 'priority' })), '{"S-1":"slots"}');

// DS-2115: which cap's slots are all held by running workers, and which holders are not progressing.
{
  const flagged = { waits: { progress: { escalated: '2026-11-16T09:00:00.000Z' } } };
  const queue = (slug, tickets, more = {}) => ({ slug, q: { tickets: Object.fromEntries(Object.entries(tickets).map(([key, v]) => [key, { key, state: 'running', ...v }])) }, ...more });
  const full = (queues, more = {}) => JSON.stringify(slotsFull({ queues, slug: 'acme__a', cap: 2, machineAll: 2, machineCap: 2,
    countOf: (o) => Object.values(o.q.tickets).filter((x) => x.state === 'running').length, here: (x) => x.state === 'running', waits: ['R-1'], ...more }));
  const a = queue('acme__a', { 'A-1': {} }), stuck = queue('acme__b', { 'B-1': flagged, 'B-2': { ...flagged, state: 'done' } });
  t('DS-2115 the machine full with progressing workers', full([a, queue('acme__b', { 'B-1': {} })]), '{"slots_full":{"scope":"machine","stuck":[],"waits":["R-1"]}}');
  t('DS-2115 its flagged holder is named with its repo, a ticket no longer running is not', full([a, stuck]), '{"slots_full":{"scope":"machine","stuck":[{"key":"B-1","repo":"acme__b"}],"waits":["R-1"]}}');
  t('DS-2115 a full repo cap reads only the repo\'s own holders', full([queue('acme__a', { 'A-1': {}, 'A-2': {} }), stuck]), '{"slots_full":{"scope":"repo","stuck":[],"waits":["R-1"]}}');
  t('DS-2115 a sibling batch\'s worker fills the repo cap too', full([a, queue('acme__a', { 'A-9': flagged })], { machineCap: null }), '{"slots_full":{"scope":"repo","stuck":[{"key":"A-9","repo":"acme__a"}],"waits":["R-1"]}}');
  t('DS-2115 the batch\'s own number full under the repo cap, its flagged holder named', full([queue('acme__a', { 'A-1': {}, 'A-2': flagged }), stuck], { cap: 3, number: 2, machineCap: 9 }), '{"slots_full":{"scope":"batch","stuck":[{"key":"A-2","repo":"acme__a"}],"waits":["R-1"]}}');
  t('DS-2115 a slot free: nothing recorded', full([a, stuck], { machineAll: 1 }), '{}');
  t('DS-2115 no machine cap: nothing recorded', full([a, stuck], { machineAll: null, machineCap: null }), '{}');
  t('DS-2115 caps of 0 with no worker running: nobody holds a slot', full([queue('acme__a', {})], { cap: 0, machineAll: 0, machineCap: 0 }), '{}');
  t('DS-2115 a queue that cannot be read: who holds the slots is not known', full([a, { slug: 'acme__b', error: 'torn' }]), '{}');
  t('DS-2115 a worker that never started holds no slot', full([a, { ...stuck, unstarted: new Set(['B-1']) }]), '{"slots_full":{"scope":"machine","stuck":[],"waits":["R-1"]}}');
}

// The digest lists the warning a line carries, in its window, under its batch.
const root = scratch('desk-metrics-');
process.env.DESK_CONFIG_ROOT = join(root, 'cfg');
const state = join(root, 'state', 'acme__widgets');
const queue = join(root, 'q', 'acme__widgets', 'queue.json');
mkdirSync(join(root, 'q', 'acme__widgets'), { recursive: true });
writeFileSync(queue, JSON.stringify({ batch: 'b', tickets: {} }));
t('a line appends', appendMetrics(state, { ...idle, at: '2026-11-16T09:00:00.000Z' }).ok, true);
t('a warning line appends', appendMetrics(state, { ...idle, at: '2026-11-16T09:30:00.000Z', warning: warningText(idle, 10) }).ok, true);
writeFileSync(metricsPath(state), `${readFileSync(metricsPath(state), 'utf8')}{"at":"torn","warning\n`);
t('only the warning lines are read, a torn line skipped', readWarnings(state).length, 1);
const dir = join(root, 'digest');
const d = await checkin({ times: ['08:00', '17:00'], now: new Date('2026-11-16T17:05:00'), dir, list: [{ slug: 'acme__widgets', batch: null, state, queue }], checkJira: () => null, promote: () => null });
const page = readFileSync(d.page, 'utf8');
t('AC4 the check-in digest lists the warning once, under Warnings', page.split('H-1 (behind R-1 on src/a.ts)').length - 1, 1);
t('the page has a Warnings heading', page.includes('### Warnings'), true);
t('a warning is counted in the push', /1 warning\(s\)/.test(d.push?.text ?? ''), true);
const d2 = await checkin({ times: ['08:00', '17:00'], now: new Date('2026-11-17T08:05:00'), dir, list: [{ slug: 'acme__widgets', batch: null, state, queue }], checkJira: () => null, promote: () => null });
t('AC5 the next check-in does not list it again', readFileSync(d2.page, 'utf8').includes('H-1 (behind'), false);
// A pass that began before that check-in (08:05) and wrote its warning after it: the next one lists it.
appendMetrics(state, { ...idle, at: '2026-11-17T08:04:00.000Z', warned_at: '2026-11-17T08:06:00.000Z', warning: warningText(idle, 10) });
const d3 = await checkin({ times: ['08:00', '17:00'], now: new Date('2026-11-17T17:05:00'), dir, list: [{ slug: 'acme__widgets', batch: null, state, queue }], checkJira: () => null, promote: () => null });
t('AC4 a warning written after a check-in its pass began before is listed in the next one', readFileSync(d3.page, 'utf8').includes('H-1 (behind R-1 on src/a.ts)'), true);
// issue-1549 AC2: a ticket whose follow_on= did not read is listed under Warnings, with its raw text.
writeFileSync(queue, JSON.stringify({ batch: 'b', tickets: { 'F-3': { key: 'F-3', state: 'done', follow_on_unreadable: { raw: '{"x": 1}', error: 'not a JSON array', at: '2026-11-17T12:00:00.000Z' } } } }));
const d4 = await checkin({ times: ['08:00', '17:00'], now: new Date('2026-11-17T17:05:00'), dir: join(root, 'digest-f'), list: [{ slug: 'acme__widgets', batch: null, state, queue }], checkJira: () => null, promote: () => null });
const page4 = readFileSync(d4.page, 'utf8');
t('issue-1549 AC2 the digest lists an unreadable follow-on under Warnings', page4.slice(page4.indexOf('### Warnings')).includes('F-3: follow-on unreadable: {"x": 1}'), true);
// A ticket whose PR merged before the check-in has moved to the archive, and is listed still.
writeFileSync(queue, JSON.stringify({ batch: 'b', tickets: {} }));
const archive = archivePath(queue);
writeFileSync(archive, JSON.stringify({ tickets: { 'F-4': { key: 'F-4', state: 'done', merged_at: '2026-11-17T13:00:00.000Z', follow_on_unreadable: { raw: '{}', error: 'not a JSON array', at: '2026-11-17T12:00:00.000Z' } } } }));
const d5 = await checkin({ times: ['08:00', '17:00'], now: new Date('2026-11-17T17:05:00'), dir: join(root, 'digest-g'), list: [{ slug: 'acme__widgets', batch: null, state, queue }], checkJira: () => null, promote: () => null });
const page5 = readFileSync(d5.page, 'utf8');
t('issue-1549 AC2 and so is one on a ticket archived before the check-in', page5.slice(page5.indexOf('### Warnings')).includes('F-4: follow-on unreadable: {}'), true);
rmSync(archive);
// #1625 AC4: a placed ticket a pass moved reaches the next check-in from that pass's line, and is pushed.
appendMetrics(state, { ...idle, at: '2026-11-18T09:00:00.000Z', moved_at: '2026-11-18T09:00:05.000Z', queue_moves: [{ key: 'P-1', from: 1, to: 4, gain_min: 45, text: 'from 1 to 4, the queue finishes about 45m sooner' }] });
t('#1625 AC4 the moves a pass made are read from its line', JSON.stringify(readQueueMoves(state).map((m) => [m.key, m.from, m.to, m.gain_min])), '[["P-1",1,4,45]]');
const d6 = await checkin({ times: ['08:00', '17:00'], now: new Date('2026-11-18T17:05:00'), dir, list: [{ slug: 'acme__widgets', batch: null, state, queue }], checkJira: () => null, promote: () => null });
t('#1625 AC4 the next check-in lists the move and pushes it', `${readFileSync(d6.page, 'utf8').includes('`P-1` moved from 1 to 4, the queue finishes about 45m sooner')} ${/1 placed ticket\(s\) moved/.test(d6.push?.text ?? '')}`, 'true true');
// DS-698: setup-worktree.sh's steps line, and a repo's medians per step over its new worktrees.
t('DS-698 AC1 the steps line reads as seconds per step', JSON.stringify(parseSetupSteps('[setup-worktree] done\n[setup-worktree] steps=config:1,checkout:3,install:40\n[setup-worktree] worktree=/w')), '{"config":1,"checkout":3,"install":40}');
t('DS-698 output with no steps line reads as null', parseSetupSteps('[setup-worktree] worktree=/w'), null);
const sm = join(root, 'state', 'setup__medians');
appendMetrics(sm, { at: '2026-11-20T09:00:00.000Z', setup: [{ key: 'A-1', kept: false, steps: { checkout: 2, install: 30 } }, { key: 'A-2', kept: true, steps: { checkout: 1 } }] });
appendMetrics(sm, { at: '2026-11-21T09:00:00.000Z', setup: [{ key: 'A-3', kept: false, steps: { checkout: 4, install: 90 } }, { key: 'A-4', kept: false, steps: { checkout: 3, install: 70 } }] });
appendMetrics(sm, { at: '2026-11-21T10:00:00.000Z', setup: [] });
const med = setupMedians(sm);
t('DS-698 medians are over new worktrees only, kept ones counted apart', JSON.stringify([med.new, med.kept]), '[3,1]');
t('DS-698 the median per step', JSON.stringify(med.steps), '{"checkout":{"median":3,"max":4,"n":3},"install":{"median":70,"max":90,"n":3}}');
t('DS-698 the median total', med.total, 73);
t('DS-698 the report names the repo, the span and each step', setupMediansText('setup__medians', med).split('\n')[0], 'setup__medians: 3 new worktree setups, 2026-11-20 to 2026-11-21, median total 73s (1 kept, not counted)');
// A batch pass logs under <slug>/batches/<name>/: the repo's medians read its standing and named batches together.
const ar = join(root, 'ar');
appendMetrics(join(ar, 'acme__w'), { at: '2026-11-21T09:00:00.000Z', setup: [{ key: 'B-1', kept: false, steps: { install: 10 } }] });
appendMetrics(join(ar, 'acme__w', 'batches', 'B-9'), { at: '2026-11-20T09:00:00.000Z', setup: [{ key: 'B-2', kept: false, steps: { install: 30 } }] });
mkdirSync(join(ar, 'empty__repo'), { recursive: true });
appendMetrics(join(ar, 'acme__w', 'batches', '.done', 'B-5'), { at: '2026-11-19T09:00:00.000Z', setup: [{ key: 'B-3', kept: false, steps: { install: 50 } }] });
const rs = repoStates(ar);
t('DS-698 each repo lists its standing, named and archived batches, and a repo with no metrics is left out', JSON.stringify(rs.map((r) => [r.slug, r.states.length])), '[["acme__w",3]]');
const am = setupMedians(rs[0].states);
t('DS-698 a repo\'s medians cover its named and archived batches, spanning all of them', JSON.stringify([am.new, am.steps.install.median, am.from.slice(0, 10), am.to.slice(0, 10)]), '[3,30,"2026-11-19","2026-11-21"]');
t('DS-698 a repo with no setups says so', setupMediansText('x', setupMedians(join(root, 'state', 'none'))), 'x: no new worktree setups recorded');

const bad = join(root, 'bad');
mkdirSync(metricsPath(bad), { recursive: true });
t('AC3 a metrics file that cannot be written says why, and throws nothing', appendMetrics(bad, idle).ok, false);

// DS-1703: where a pass's time went.
let clockNow = 1000;
const clock = phaseClock(1000, { now: () => clockNow });
clockNow = 1400; clock.mark('liveness');
clockNow = 1450; clock.mark('reconcile');
clockNow = 9450; clock.mark('liveness');
const phases = clock.end(10000);
t('DS-1703 AC1 each phase run gets its milliseconds, in the order run, a phase run twice summed', JSON.stringify(phases), '{"setup":400,"liveness":600,"reconcile":8000}');
const total = Object.values(phases).reduce((a, b) => a + b, 0);
t('DS-1703 AC1 the phases add up to within 5% of the duration', Math.abs(total - 9000) <= 0.05 * 9000, true);
t('DS-1703 AC3 the three slowest phases, slowest first', JSON.stringify(slowestPhases({ phases: { a: 5, b: 50, c: 20, d: 30 } })), '[["b",50],["d",30],["c",20]]');
t('DS-1703 AC3 a line from before phases were recorded has none', slowestPhases({ duration_ms: 5 }).length, 0);
t('DS-1703 AC3 desk-q\'s line names the last pass\'s time and its three slowest phases',
  phasesLines({ duration_ms: 229000, phases: { setup: 1000, spawn: 121000, reconcile: 40000, 'live reads': 20400, verdict: 300 } }, (ms) => `${ms / 1000}s`)[0],
  'last pass took 229s; slowest: spawn 121s · reconcile 40s · live reads 20.4s');
// The format is desk-q's own `took`, read through the repo screen in test_desk_q_eta.mjs.
t('DS-1703 AC3 and no line for a pass that recorded none', phasesLines({ duration_ms: 5 }, String).length + phasesLines(null, String).length, 0);
t('DS-1703 AC2 a git call is named by its subcommand, its -C value skipped', callName('git', ['-C', '/x/y', 'fetch', 'origin', 'main']), 'git fetch origin');
t('DS-1703 AC2 a node script is named by its file', callName(process.execPath, ['/a/b/queue.mjs', 'set', 'K-1']), 'queue.mjs set');
// The subprocess timing cases start real processes, so they sit in test_pass_slow_calls.mjs (L2).

// A killed pass's line, from the progress it kept.
{
  const ks = join(root, 'killed'), T0 = Date.parse('2026-12-27T12:28:44.000Z'), started = new Date(T0).toISOString();
  let now = T0;
  const c = phaseClock(T0, { now: () => now });
  now = T0 + 1000; c.mark('reconcile');
  now = T0 + 5000; c.mark('spawn loop');
  keepProgress(ks, { at: started, pid: 77, ...c.sofar });
  const killed = killedLine(ks, { at: started, pid: 77, repo: 'acme__widgets', now: T0 + 1_200_000 });
  t('DS-2052 AC4 a killed pass has a line with the time each step took and the step it was in', JSON.stringify(killed),
    JSON.stringify({ at: started, repo: 'acme__widgets', batch: null, by: 'supervisor', killed: true, killed_in: 'spawn loop', duration_ms: 1_200_000, phases: { setup: 1000, reconcile: 4000, 'spawn loop': 1_195_000 } }));
  t('DS-2052 AC4 its steps add up to its duration', Object.values(killed.phases).reduce((a, b) => a + b, 0), 1_200_000);
  t('DS-2052 AC4 progress another pass left is not taken for it', JSON.stringify([killedLine(ks, { at: started, pid: 78, repo: 'r', now: T0 + 10 })].map((l) => [l.killed_in, l.phases])[0]), '["load",{"load":10}]');
  appendMetrics(ks, { ...idle, held_by: { 'H-1': 'slots' } });
  appendMetrics(ks, killed);
  t('DS-2052 the last pass\'s state is still read from the last line a pass wrote itself', JSON.stringify(latestLine(ks)?.held_by), '{"H-1":"slots"}');

  // How long starts and the steps after them took, for the spawn loop's time gate.
  const ts = join(root, 'times');
  t('DS-2052 AC1 with no passes there is nothing to go by', JSON.stringify(recentTimes(ts)), '{"starts":[],"later":[]}');
  const phasesOf = (spawn, ...later) => ({ setup: 1, 'spawn loop': spawn, ...Object.fromEntries(later.map((ms, i) => [`after ${i}`, ms])) });
  appendMetrics(ts, { at: started, phases: { setup: 5 } });
  appendMetrics(ts, { at: started, spawned: 4, phases: phasesOf(200, 10, 20) });
  appendMetrics(ts, { at: started, spawned: 2, starts: [{ key: 'A', ms: 90 }, { key: 'B', ms: 70 }], phases: phasesOf(120, 30, 40) });
  appendMetrics(ts, { at: started, spawned: 0, starts: [], phases: phasesOf(0, 5) });
  appendMetrics(ts, { at: started, killed: true, killed_in: 'after 0', phases: phasesOf(300, 500) });
  appendMetrics(ts, { at: started, killed: true, killed_in: 'spawn loop', phases: phasesOf(900) });
  t('DS-2052 AC1 a pass gives its longest start, an older line its loop shared among its starts, and one with none no start time', JSON.stringify(recentTimes(ts).starts), '[90,50]');
  t('DS-2052 AC1 the later steps are those after the spawn loop, a killed pass\'s as far as they got, none where it never reached them', JSON.stringify(recentTimes(ts).later), '[500,5,70,30]');
  for (let i = 0; i < RECENT_PASSES; i += 1) appendMetrics(ts, { at: started, spawned: 0, starts: [], phases: phasesOf(0, 7) });
  t('DS-2052 AC1 only the last passes count', JSON.stringify(recentTimes(ts)), JSON.stringify({ starts: [], later: Array(RECENT_PASSES).fill(7) }));
}

rmSync(root, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
