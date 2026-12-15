// suite: pass lock requests effects: what a pass reads from and drops in the machine's lock queue, against a lease store on disk
// layer: L1
import { lockRequestsRun } from '../desk/bin/pass/lock-requests-run.mjs';
import { scratch } from './scratch.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
let fails = 0;
const j = (x) => JSON.stringify(x);
const t = (name, got, want) => { const ok = j(got) === j(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${j(got)}${ok ? '' : ` (want ${j(want)})`}`); };

const T = scratch('desk-pass-lock-requests-run-');
process.env.DESK_LEASE_DIR = T;
const STORE = join(T, 'leases.json');
const want = (ticket, o = {}) => ({ want: `W-${ticket}`, pool: 'slot:heavy', units: 1, owner: { pid: 999999 }, arrived: '2026-12-01T10:00:00Z', away: '2026-12-01T10:05:00Z', resumable: { repo: 'acme__web', ticket }, ...o });
const store = (...wants) => writeFileSync(STORE, JSON.stringify({ leases: [], wants }));
const left = () => JSON.parse(readFileSync(STORE, 'utf8')).wants.map((w) => w.resumable.ticket);
const ON = { 'lease-kinds': 'slot=on', 'lock-durable-requests': 'on', 'lock-exit-resume': 'on' };
const run = ({ rows = ON, dry = true, report = { failed: [] }, own = {} } = {}) => lockRequestsRun({
  env: { machineValue: (k) => rows[k] ?? null, repoSlug: () => 'acme__web', lockDir: () => join(T, 'locks'), psRows: () => [] },
  dry, queueFile: join(T, 'queue.json'), tickets: () => own, report,
});
const OFFER = { offered: '2026-12-01T10:10:00Z' };
const OFF = { ...ON, 'lock-exit-resume': 'off' };
const resume = { key: 'DS-3', lock_resume: { pool: 'test' } };

store(want('DS-3', OFFER), want('DS-4'));
t('DS-1149 AC2 with the lever on, a lock park holds once its request is offered a slot, and not while it waits',
  ['DS-3', 'DS-4'].map((k) => run().parkFree(k, 'test').holds), [true, false]);
t('DS-1149 a resume has a slot only while one is offered to its request, and a ticket with no lock park never has',
  [run().offered(resume), run().offered({ ...resume, key: 'DS-4' }), run().offered({ key: 'DS-3' })], [true, false, false]);
{
  const r = run();
  store(want('DS-3'));
  t('DS-1149 the offer is read as the resume is about to start, so one withdrawn since the pass began is not trusted', r.offered(resume), false);
}

store(want('DS-3'), want('DS-5', { resumable: { repo: 'other__repo', ticket: 'DS-5' } }));
const dryOff = run({ rows: OFF });
t('DS-1149 with the lever off, a dry run drops nothing and the park clears, saying so',
  [left(), dryOff.parkFree('DS-3', 'test').holds, /not dropped \(dry run\)/.test(dryOff.parkFree('DS-3', 'test').note)], [['DS-3', 'DS-5'], true, true]);
const off = run({ rows: OFF, dry: false });
t('DS-1149 with the lever off, this repo\'s away requests are dropped before any resume starts, another repo\'s kept, and the park clears',
  [left(), off.parkFree('DS-3', 'test').holds], [['DS-5'], true]);

{
  store(want('DS-3', OFFER));
  const r = run({ dry: false, own: { 'DS-3': { key: 'DS-3', state: 'parked', park: { clears_when: { kind: 'lock' } } } } });
  const s = r.snapshot();
  t('DS-1700 the step\'s snapshot names this batch\'s own tickets and when the pass began', [[...s.own], typeof s.began, s.began <= Date.now()], [['DS-3'], 'number', true]);
  r.handlers['decline-offers']({ declines: [{ repo: 'acme__web', ticket: 'DS-3', offered: OFFER.offered, why: 'DS-3 is parked and this pass did not resume it' }] });
  const w = JSON.parse(readFileSync(STORE, 'utf8')).wants[0];
  t('DS-1700 AC2 the decline handler hands the offered slot on', [w.offered ?? null, w.misses, w.passed != null], [null, 1, true]);
}

writeFileSync(STORE, 'not json');
const why = (f) => { try { f(); return null; } catch (e) { return e.message.split(':')[0]; } };
t('DS-1149 a store that does not read leaves the park as it is, with the lever on or off',
  [why(() => run().parkFree('DS-3', 'test')), why(() => run({ rows: OFF, dry: false }).parkFree('DS-3', 'test'))],
  ['the lease store could not be read', 'its lock requests could not be dropped']);
t('DS-1178 nor does it offer a resume a slot or give the step any requests', [run().offered(resume), run().snapshot().requests], [false, null]);
const report = { failed: [] };
run({ report }).handlers['drop-requests']({ drops: [{ repo: 'acme__web', ticket: 'DS-3', why: 'x' }] });
t('DS-1178 a drop that fails is said on the report, naming the ticket', [report.failed.length, report.failed[0]?.startsWith('lock requests: could not drop DS-3: ')], [1, true]);
run({ report }).handlers['decline-offers']({ declines: [{ repo: 'acme__web', ticket: 'DS-3', offered: OFFER.offered, why: 'x' }] });
t('DS-1700 a decline that fails is said on the report, naming the ticket', report.failed[1]?.startsWith('lock requests: could not hand on the slots offered to DS-3: '), true);

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
