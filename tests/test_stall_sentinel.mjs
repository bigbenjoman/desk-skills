// suite: stall sentinel (a stalled batch's diagnosis, its once-a-stall soft-hold release, and its push)
// layer: L1
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sentinelStep, releaseOf, stallHours, stallMode, runSentinel, takeRelease, readState, logPath, statePath, rowOf, RELEASE_PASSES } from '../desk/bin/stall-sentinel.mjs';
import { appendMetrics, readWarnings, heldBy } from '../desk/bin/pass-metrics.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// The passes of the 2026-11-28 to 29 stall, recorded in desk-skills' passes.jsonl, with only the fields
// the sentinel reads: every pass held its 13 eligible tickets on "slots" while 0 of 30 workers ran.
const HERE = dirname(fileURLToPath(import.meta.url));
const RECORDED = readFileSync(join(HERE, 'fixtures', 'stall-sentinel', 'passes-2026-11-29.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// Each pass in turn, as the pass runs the step on writing its line: the events and pushes by pass time.
function replay(lines, { mode = 'shadow', hours = 3, from = {} } = {}) {
  let prev = from;
  const events = [], pushes = [], states = [];
  lines.forEach((l, i) => {
    const r = sentinelStep(prev, lines.slice(0, i + 1), { now: l.at, hours, mode, slug: 'o__r' });
    events.push(...r.events);
    if (r.push) pushes.push({ at: l.at, ...r.push });
    prev = r.next;
    states.push(prev);
  });
  return { events, pushes, last: prev, states };
}
const at = (iso) => new Date(Date.parse('2026-12-01T00:00:00Z') + iso * 60_000).toISOString();
// A synthetic pass `m` minutes in: ready work, nothing spawned or merged, `held_by` as given.
const pass = (m, held_by, extra = {}) => ({ at: at(m), eligible: Object.keys(held_by).length, spawned: 0, merged: 0, running: 1, cap: { config: 4, effective: 4 }, held_by, ...extra });
const series = (held_by, n, extra) => Array.from({ length: n }, (_, i) => pass(i * 3, held_by, extra));
const kinds = (events) => events.map((e) => `${e.kind}${e.key ? ` ${e.key}` : ''}`);

// AC8: the hours and the mode, unset or unreadable.
t('AC8 stall-hours unset is 3', stallHours(undefined), 3);
t('AC8 stall-hours empty, zero or a word is 3', [stallHours(''), stallHours('0'), stallHours('soon'), stallHours('-2')], [3, 3, 3, 3]);
t('AC8 stall-hours set is read, a list item too', [stallHours('5'), stallHours(['1.5'])], [5, 1.5]);
t('stall-sentinel unset or unknown is shadow; on and off are read', [stallMode(undefined), stallMode('bogus'), stallMode('ON'), stallMode(['off'])], ['shadow', 'shadow', 'on', 'off']);

// The recorded stall, at shadow.
{
  const r = replay(RECORDED);
  const diag = r.events.filter((e) => e.kind === 'diagnosis');
  // The pass at 21:43:59Z recorded a spawn, so the stall runs from the pass after it.
  t('AC1 one diagnosis for the recorded stall', diag.length, 1);
  t('AC1 it starts at the first pass after the last spawn, and is written 3 h on', [diag[0].since, diag[0].at], ['2026-11-28T21:45:32.984Z', '2026-11-29T00:47:28.343Z']);
  t('AC1 it names each held ticket\'s hold and the row behind it', [diag[0].holds.length, diag[0].holds[0]], [13, { key: 'DS-1091', reason: 'slots', row: '§3b "Autopilot worker concurrency"', soft: true }]);
  t('AC2 held on slots while 0 of 30 ran: the slot count disagrees', diag[0].slots_disagree, true);
  const would = r.events.filter((e) => e.kind === 'would-release');
  t('AC3 at shadow it logs the ticket it would release, the highest ranked, by 00:47Z', would.map((e) => [e.key, e.at]), [['DS-1091', '2026-11-29T00:47:28.343Z']]);
  t('AC3 at shadow nothing is released for the next pass', r.states.map((s) => releaseOf(s, 'shadow')).filter(Boolean).length, 0);
  t('AC3 a shadow release is not taken at on either', releaseOf(r.states.at(-2), 'on'), null);
  t(`AC6 ${RELEASE_PASSES} passes on, still stalled: one push naming the rule and the tickets`, r.pushes.map((p) => p.at), ['2026-11-29T00:53:28.651Z']);
  t('AC6 the push names the rule, the tickets and the release', /held by the batch's local slot reservation under §3b "Autopilot worker concurrency": DS-1091, DS-1061,.*DS-1038; a shadow release of DS-1091 did not move it in 2 passes/.test(r.pushes[0].text), true);
  t('AC7 the stall going on into the morning pushes nothing more', r.pushes.length, 1);
  t('the 07:33Z spawn ends the stall: its state is reset', r.last, {});
}

// The recorded stall, at on.
{
  const r = replay(RECORDED, { mode: 'on' });
  const reservation = 'the batch\'s local slot reservation under §3b "Autopilot worker concurrency"';
  t('AC4 at on the highest ranked held ticket is released past the rule it bypasses', r.events.filter((e) => e.kind === 'release').map((e) => [e.key, e.rule]), [['DS-1091', reservation]]);
  const i = RECORDED.findIndex((l) => l.at === '2026-11-29T00:47:28.343Z');
  t('AC4 the next pass takes it', releaseOf(r.states[i], 'on'), { key: 'DS-1091', rule: reservation, reason: 'slots' });
  t('AC4 once: a taken release is not taken again', releaseOf({ ...r.states[i], release: { ...r.states[i].release, taken: true } }, 'on'), null);
  t('AC4 a release made at on is not taken once the row is back at shadow', releaseOf(r.states[i], 'shadow'), null);
  t('AC6 it pushes when the release did not move it', /releasing DS-1091 did not move it/.test(r.pushes[0]?.text ?? ''), true);
}

// AC5: a hard hold is never relaxed; the highest ranked soft one is.
{
  const r = replay(series({ 'A-1': 'memory', 'A-2': 'priority', 'A-3': 'usage', 'A-4': 'collision' }, 62), { mode: 'on' });
  t('AC5 the release passes over the hard holds to the highest ranked soft one', r.events.filter((e) => e.kind === 'release').map((e) => [e.key, e.reason]), [['A-2', 'priority']]);
  t('AC5 a collision is soft, under its row', rowOf('collision'), '§3b "Per-file collision budget"');
  const spent = replay(series({ 'A-1': 'memory', 'A-2': 'priority' }, 64), { mode: 'on' });
  t('AC6 a release that did not move it names the hard rule beside it too, once', [spent.pushes.length, spent.pushes[0]?.text.includes(`held by ${rowOf('priority')} and ${rowOf('memory')}: A-1, A-2; releasing A-2 did not move it`)], [1, true]);
  const hard = replay(series({ 'B-1': 'memory', 'B-2': 'usage', 'B-3': 'other' }, 62), { mode: 'on' });
  t('AC5 only hard holds: nothing is released', hard.events.filter((e) => /release/.test(e.kind)).length, 0);
  t('AC6 only hard holds: one push at once, naming each rule and the tickets', hard.pushes.map((p) => p.at), [at(180)]);
  t('AC6 the push text', hard.pushes[0].text, 'o__r: no spawn or merge for 3 h, held by a hold on every spawn (a red base, maintenance, a harm signal) and §3b "Spawn gate (available memory)" and §3b "Usage pacing headroom (points)": B-1, B-2, B-3');
  t('AC7 the same rule is not pushed again over the next passes', replay(series({ 'B-1': 'memory' }, 200)).pushes.length, 1);
  const full = replay(series({ 'C-1': 'slots' }, 62, { running: 4 }), { mode: 'on' });
  t('AC5 slots with every slot running is a hard hold: no release, a push', [full.events.filter((e) => /release/.test(e.kind)).length, full.pushes.length], [0, 1]);
  t('AC2 slots with every slot running: the slot count agrees', full.events.find((e) => e.kind === 'diagnosis').slots_disagree, false);
  const lock = replay(series({ 'F-1': 'slots', 'F-2': 'slots' }, 62, { running: 0, test_lock: ['F-1', 'F-2'] }), { mode: 'on' });
  t('AC5 a ticket the test-lock queue held is a hard hold under its own name, not slots', [lock.events.find((e) => e.kind === 'diagnosis').holds.map((h) => [h.reason, h.soft]), lock.events.filter((e) => /release/.test(e.kind)).length, lock.pushes.length], [[['test-lock', false], ['test-lock', false]], 0, 1]);
  const busy = replay(series({ 'W-1': 'worktree', 'P-1': 'preview-build' }, 62, { running: 0 }), { mode: 'on' });
  t('DS-1705 a worktree or preview-build hold is hard under its own name, not soft slots', [busy.events.find((e) => e.kind === 'diagnosis').holds.map((h) => [h.reason, h.soft, h.row]), busy.events.filter((e) => /release/.test(e.kind)).length, busy.pushes.length], [[['worktree', false, rowOf('worktree')], ['preview-build', false, rowOf('preview-build')]], 0, 1]);
  t('DS-1705 each is named by its own row, never as an unrecorded hold', ['worktree', 'preview-build'].map(rowOf).some((r) => r.startsWith('an unrecorded hold')), false);
  // Memory and usage hold, then usage clears with the stall going on: memory was pushed already.
  const mixed = [...series({ 'G-1': 'memory', 'G-2': 'usage' }, 62), ...series({ 'G-1': 'memory', 'G-2': 'memory' }, 30).map((l, i) => ({ ...l, at: at(62 * 3 + i * 3) }))];
  t('AC7 a rule pushed beside another is not pushed again once that other clears', replay(mixed).pushes.length, 1);
  const added = [...series({ 'G-1': 'memory' }, 62), ...series({ 'G-1': 'memory', 'G-2': 'usage' }, 30).map((l, i) => ({ ...l, at: at(62 * 3 + i * 3) }))];
  t('AC6 a new rule joining the stall is pushed, once', replay(added).pushes.map((p) => p.key), ['stall:o__r:2026-12-01T00:00:00.000Z:§3b "Spawn gate (available memory)"', 'stall:o__r:2026-12-01T00:00:00.000Z:§3b "Usage pacing headroom (points)"']);
  // A stall longer than the metrics tail read: the tail's first line moves on each pass.
  let prev = {}, pushes = 0;
  const long = series({ 'H-1': 'memory' }, 200);
  long.forEach((l, i) => { const r = sentinelStep(prev, long.slice(Math.max(0, i - 70), i + 1), { now: l.at, mode: 'on' }); prev = r.next; if (r.push) pushes++; });
  t('AC7 a stall older than the tail read keeps its start and pushes once', [prev.since, pushes], [at(0), 1]);
}

// AC4: the release goes to the highest ranked held ticket, by the queue's order, a collision too.
{
  const by = heldBy({ unspawned: ['K-3'], priority: ['K-3'], collisions: ['K-1'], order: ['K-1', 'K-2', 'K-3'] });
  t('held_by comes in the queue\'s order', Object.keys(by), ['K-1', 'K-3']);
  t('AC4 a higher ranked collision is released ahead of a lower ranked priority hold', replay(series(by, 62), { mode: 'on' }).events.filter((e) => e.kind === 'release').map((e) => e.key), ['K-1']);
}

// What is not a stall.
{
  t('under stall-hours: nothing', replay(series({ 'D-1': 'priority' }, 60)).events.length, 0);
  t('stall-hours set to 1 diagnoses an hour in', replay(series({ 'D-1': 'priority' }, 21), { hours: 1 }).events.map((e) => e.at)[0], at(60));
  const merged = series({ 'D-1': 'priority' }, 62);
  merged[30].merged = 1;
  t('a merge in the window restarts the clock', replay(merged).events.length, 0);
  t('no ready work is no stall', replay(series({}, 62).map((l) => ({ ...l, eligible: 0 }))).events.length, 0);
  t('off reads nothing', replay(series({ 'D-1': 'priority' }, 80), { mode: 'off' }).events.length, 0);
  const again = series({ 'D-1': 'priority' }, 62);
  const r = replay([...again, { ...pass(62 * 3, {}), spawned: 1 }, ...series({ 'D-1': 'priority' }, 62).map((l, i) => ({ ...l, at: at(63 * 3 + i * 3) }))]);
  t('a new stall after a spawn gets its own diagnosis and release', kinds(r.events).filter((k) => k !== 'push'), ['diagnosis', 'would-release D-1', 'diagnosis', 'would-release D-1']);
}

// Recorded on disk: the step as the pass runs it, the release taken once, and the digest line.
{
  const state = scratch('stall-sentinel-');
  const lines = series({ 'E-1': 'priority', 'E-2': 'memory' }, 61);
  for (const l of lines) appendMetrics(state, l);
  // A pass killed at its limit says nothing of the batch, so it ends no stall.
  appendMetrics(state, { at: at(60 * 3 + 1), killed: true, killed_in: 'spawn loop', phases: {} });
  const now = at(61 * 3);
  const r = runSentinel(state, pass(61 * 3, { 'E-1': 'priority', 'E-2': 'memory' }), { now, hours: 3, mode: 'on', slug: 'o__r' });
  t('runSentinel diagnoses and releases over the file and this pass\'s line', r.lines.length, 2);
  t('the state records the release, not yet taken', [readState(state).release?.key, readState(state).release?.taken], ['E-1', false]);
  t('a dry take reads it and records nothing', [takeRelease(state, { now, mode: 'on', dry: true }).key, readState(state).release.taken], ['E-1', false]);
  t('the next pass takes it', takeRelease(state, { now: at(62 * 3), mode: 'on' }).key, 'E-1');
  t('and the one after does not', takeRelease(state, { now: at(63 * 3), mode: 'on' }).key, null);
  const log = readFileSync(logPath(state), 'utf8').trim().split('\n').map((l) => JSON.parse(l).kind);
  t('the log holds the diagnosis, the release and its taking', log, ['diagnosis', 'release', 'release-taken']);
  const before = readFileSync(statePath(state), 'utf8');
  const off = runSentinel(state, pass(64 * 3, { 'E-1': 'priority', 'E-2': 'memory' }), { now: at(64 * 3), mode: 'off' });
  t('off runs nothing and records nothing, on a stalled pass', [off.lines, readFileSync(statePath(state), 'utf8') === before, readFileSync(logPath(state), 'utf8').trim().split('\n').length], [[], true, 3]);
  appendMetrics(state, { at: at(70 * 3), stall_warning: 'o__r: no spawn or merge for 3 h, held by x: E-2', stall_warned_at: at(71 * 3) });
  t('the check-in digest reads a stall push from the metrics line, at the time it was written', readWarnings(state).map((w) => [w.at, w.text]), [[at(71 * 3), 'stall: o__r: no spawn or merge for 3 h, held by x: E-2']]);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
