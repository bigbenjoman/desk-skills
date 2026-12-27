// suite: spawn-hold (a timed hold that starts no local worker on this computer until a set time)
// layer: L2
// covers: desk/bin/spawn-hold.mjs desk/bin/desk-env-cli.mjs desk/bin/pass/eligibility.mjs desk/bin/pass/report.mjs desk/bin/stuck-time.mjs desk/bin/repo-stall.mjs desk/bin/desk-q-model.mjs
// A scratch hold directory (DESK_MAINT_DIR) and HOME, on a fixed clock in UTC: the end-time forms, the
// command, the pass's step and spawn gate, the hold's cause, the repo-stalled check and desk-q's note.
// Nothing touches your real ~/.desk-autopilot.
import { scratch } from './scratch.mjs';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

process.env.TZ = 'UTC';
const T = scratch('spawn-hold-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MAINT_DIR = join(T, 'maint');
delete process.env.DESK_AUTOPILOT_WORKER;
const DIR = process.env.DESK_MAINT_DIR;
const SH = await import('../desk/bin/spawn-hold.mjs');
const { runSteps } = await import('../desk/bin/pass/run-phase.mjs');
const { decideEligibility } = await import('../desk/bin/pass/eligibility.mjs');
const { heldHoldOf, holdOf } = await import('../desk/bin/pass/report.mjs');
const ST = await import('../desk/bin/stuck-time.mjs');
const { stallOf } = await import('../desk/bin/repo-stall.mjs');
const { spawnHoldLines } = await import('../desk/bin/desk-q-model.mjs');
const { metricsPath } = await import('../desk/bin/pass-metrics.mjs');

const NOW = new Date('2026-12-14T12:00:00Z');
const at = (s) => SH.parseUntil(s, NOW).at?.toISOString() ?? null;

// ---- the end time ----------------------------------------------------------------------------------
t('a duration +30m ends 30 minutes on', at('+30m'), '2026-12-14T12:30:00.000Z');
t('+2h and +1h30m', [at('+2h'), at('+1h30m')], ['2026-12-14T14:00:00.000Z', '2026-12-14T13:30:00.000Z']);
t('HH:MM later today is today', at('14:30'), '2026-12-14T14:30:00.000Z');
t('HH:MM already past today is tomorrow', at('09:15'), '2026-12-15T09:15:00.000Z');
t('an ISO time', at('2026-12-14T18:00:00Z'), '2026-12-14T18:00:00.000Z');
t('AC5 no end time is refused, with the reason', /needs an end time/.test(SH.parseUntil('', NOW).bad ?? ''), true);
t('AC5 a word that is not a time is refused', /is not an end time/.test(SH.parseUntil('forever', NOW).bad ?? ''), true);
t('a time already past is refused', /already passed/.test(SH.parseUntil('2026-12-14T11:00:00Z', NOW).bad ?? ''), true);
t('+0m is no hold at all, refused', !!SH.parseUntil('+0m', NOW).bad, true);

// ---- the command -----------------------------------------------------------------------------------
const cli = (args, o = {}) => SH.holdCli(args, { dir: DIR, now: NOW, worker: false, ...o });
let r = cli([]);
t('AC5 `desk-env hold` with no time is refused, exit 2, saying why', [r.code, /needs an end time/.test(r.out), existsSync(SH.holdFile(DIR))], [2, true, false]);
r = cli(['+30m']);
t('AC1 `desk-env hold +30m` sets the hold and says until when', [r.code, /until 2026-12-14 12:30 local/.test(r.out), SH.readHold(DIR)?.until.toISOString()], [0, true, '2026-12-14T12:30:00.000Z']);
t('status names its end', cli(['status']).out, 'held: no local worker starts on this computer until 2026-12-14 12:30 local (2026-12-14T12:30:00Z)');
t('a worker may not set or lift it', [cli(['+1h'], { worker: true }).code, cli(['off'], { worker: true }).code, SH.readHold(DIR)?.until.toISOString()], [4, 4, '2026-12-14T12:30:00.000Z']);
t('a worker may read it', cli(['status'], { worker: true }).code, 0);
r = cli(['off']);
t('AC3 `desk-env hold off` lifts it early', [r.code, SH.readHold(DIR), cli(['status']).out], [0, null, 'no spawn hold']);
t('lifting with none says so', cli(['off']).out, 'no spawn hold to lift');
t('extra words are a usage error', cli(['+30m', 'now']).code, 2);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = spawnSync(process.execPath, [join(root, 'desk/bin/desk-env-cli.mjs'), 'hold'], { encoding: 'utf8', cwd: T, env: { ...process.env, DESK_CONFIG: join(T, 'none.md') } });
t('AC5 the command line refuses a hold with no end time, exit 2', [run.status, /needs an end time/.test(run.stderr)], [2, true]);

// ---- the pass's step --------------------------------------------------------------------------------
SH.setHold(new Date('2026-12-14T12:30:00Z'), { dir: DIR, now: NOW });
let s = SH.holdStep({ dir: DIR, now: NOW });
t('AC1 before its end the step holds, naming the end', [s.hold?.startsWith('a timed spawn hold holds every spawn on this computer until 2026-12-14T12:30:00Z'), s.line], [true, null]);
const after = new Date('2026-12-14T12:31:00Z');
t('a dry run past the end says it ended and keeps the record', [SH.holdStep({ dir: DIR, now: after, dry: true }).hold, existsSync(SH.holdFile(DIR))], [null, true]);
s = SH.holdStep({ dir: DIR, now: after });
t('AC2 past its end the step holds nothing and says the hold ended', [s.hold, s.line], [null, 'spawn hold: ended at 2026-12-14 12:30 local (2026-12-14T12:30:00Z); local workers start again']);
t('AC2 the record is gone, so only one pass says it', [existsSync(SH.holdFile(DIR)), SH.holdStep({ dir: DIR, now: after })], [false, { hold: null, line: null }]);
mkdirSync(DIR, { recursive: true });
writeFileSync(SH.holdFile(DIR), '{"set_at":"2026-12-14T12:00:00Z"}');
t('a record with no end time holds nothing', SH.holdStep({ dir: DIR, now: NOW }).hold, null);

// ---- the pass's spawn gate --------------------------------------------------------------------------
const snap = (tickets, more = {}) => ({
  tickets, budget: { raw: 'none', label: 'the batch budget' }, modelsBad: null, checkin: { ok: true },
  health: { stalls: [], holding: [], budgetHold: null }, pace: { bad: null, hold: false, line: 'pace: on pace' }, paceProbe: '',
  memory: { low: false, avail: 20, hold: 4, start: 8, dropTo: 1 }, lockQueue: null,
  spawnGrant: { may: true, key: 'autopilot-workers', perm: 'yes', queueBin: '/bin/queue.mjs' },
  maintHold: false, timedHold: null, usageHold: null, probes: [], pacingRow: 'Usage pacing headroom (points)', ...more,
});
function eligibility(sn) {
  let out = null;
  const lines = [];
  const handlers = {
    collides: () => false, finished: () => false, 'reboot-wait': () => null,
    report: (a) => lines.push(a.line), stall: (a) => lines.push(a.line), eligibility: (a) => { out = a; },
  };
  runSteps({ name: 'eligibility', snapshot: () => sn, decide: decideEligibility, handlers, report: { failed: [] } });
  return { ...out, lines };
}
const tickets = {
  'A-1': { key: 'A-1', state: 'triaged', open_questions: 0 },
  'A-2': { key: 'A-2', state: 'triaged', open_questions: 0, resume: 'pending' },
  'A-3': { key: 'A-3', state: 'running', open_questions: 0 },
};
let e = eligibility(snap(tickets));
t('no hold: spawns go as before', [e.held, e.spawnHeld, e.spawnable.length], [null, null, 2]);
SH.setHold(new Date('2026-12-14T12:30:00Z'), { dir: DIR, now: NOW });
const why = SH.holdStep({ dir: DIR, now: NOW }).hold;
e = eligibility(snap(tickets, { timedHold: why }));
t('AC1 the hold holds every local spawn, a resume included', [e.spawnHeld, e.spawnable.map((x) => x.key).sort()], [why, ['A-1', 'A-2']]);
t('AC1 the report says running workers carry on', e.lines.includes(`${why} (1 running carry on)`), true);
t('a cloud session uses none of this computer, so it is not held', e.cloudHeld, null);
t('the maintenance window still comes first', eligibility(snap(tickets, { timedHold: why, maintHold: true })).spawnHeld, 'the maintenance window holds every spawn');

// ---- its cause, for desk-q and the stuck-time record ---------------------------------------------------
t('its words read as the spawn-hold cause, machine-wide', [heldHoldOf(why)?.cause, heldHoldOf(why)?.scope], ['spawn-hold', 'machine']);
const hold = holdOf({ spawned: 0, eligible: 2, held: why, harmWhy: null, bins: {} });
t('the pass record names it and how to lift it', [hold.cause, hold.action?.cmd], ['spawn-hold', 'desk-env hold off']);
t('stuck time counts it as the timed spawn hold', [ST.spawnHoldCause({ held: why }), ST.causeName('spawn hold')], ['spawn hold', 'timed spawn hold']);
t('its end reads back from its words', SH.holdEnd(why)?.toISOString(), '2026-12-14T12:30:00.000Z');

// ---- AC6: the repo-stalled check -------------------------------------------------------------------
const since = new Date(NOW.getTime() - 3600e3).toISOString();
const failing = { at: NOW.toISOString(), holding: ['disk'], since: { disk: since }, results: { disk: { why: 'full' } }, fixes: { disk: 'free some disk' } };
const stall = (o) => stallOf({ slug: 'acme__widgets', state: join(T, 'state'), queue: join(T, 'queue.json'), now: +NOW, health: failing, beat: null, tick: null, ...o });
const pass = (m) => ({ at: new Date(NOW.getTime() - m * 60000).toISOString(), eligible: 2, spawned: 0, merged: 0, running: 0, held_by: { 'W-1': 'other' }, cap: { effective: 2 } });
const idle = { health: null, beat: { at: +NOW - 60000 } };
mkdirSync(join(T, 'state'), { recursive: true });
writeFileSync(metricsPath(join(T, 'state')), [pass(61), pass(30), pass(1)].map((l) => `${JSON.stringify(l)}\n`).join(''));
const live = SH.activeHold({ dir: DIR, now: NOW });
t('without a hold passes that start nothing for an hour are listed', stall({ ...idle, hold: null })?.cause, 'no-start');
t('AC6 with a hold the repo-stalled check raises nothing for the stop it makes', stall({ ...idle, hold: live }), null);
t('AC6 nor once it has ended, until the pass that removes it starts workers', [SH.activeHold({ dir: DIR, now: after }), stall({ ...idle, hold: SH.readHold(DIR) })], [null, null]);
t('the check reads the hold itself', stall({ ...idle })?.cause, undefined);
t('a failing health check is still listed under a hold: the hold does not cause it', stall({ hold: live })?.cause, 'health');

// ---- AC4: desk-q's note ---------------------------------------------------------------------------
const note = spawnHoldLines({ now: +NOW, hold: SH.activeHold({ dir: DIR, now: NOW }) }).map((l) => l.line).join(' ');
t('AC4 desk-q shows the hold and its end time', [/on hold until 12:30/.test(note), /desk-env hold off/.test(note)], [true, true]);
t('AC4 with no hold desk-q shows nothing', spawnHoldLines({ now: +NOW, hold: null }), []);
t('desk-q reads the hold itself', spawnHoldLines({ now: +NOW }).length > 0, true);
t('nor once it has ended', spawnHoldLines({ now: +after }), []);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
