// suite: host pressure and shared accounts (the measured room for local workers, unknown readings, growing swap, one slot back at a time, one owner per shared account)
// layer: L1
// covers: desk/bin/host-pressure.mjs desk/bin/pool-owner.mjs desk/bin/machine.mjs
// host-pressure.mjs on synthetic load samples with a fixed clock and a scratch machine folder, and
// pool-owner.mjs on synthetic shared-accounts rows and logins.
import {
  MIN_TREES,
  RECOVER_MS,
  nextBudget,
  pressureNow,
  pressureRoom,
  readPressure,
  stateFile,
  treeGb,
} from '../desk/bin/host-pressure.mjs';
import { sampleFile } from '../desk/bin/machine-load.mjs';
import { benchSettingError, profileProblems, sharedAccountsOf } from '../desk/bin/machine.mjs';
import { computerName, poolHold } from '../desk/bin/pool-owner.mjs';
import { scratch } from './scratch.mjs';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const MIN = 60_000;
const T0 = Date.parse('2026-12-24T09:00:00Z');
// A sample `min` minutes before T0: 40 GB available, no swap, 100 GB of disk and two workers of 2 GB.
const s = (min, over = {}) => ({ at: new Date(T0 - min * MIN).toISOString(), load_1m: 4, cores: 18, mem_avail_gb: 40, swap_used_gb: 0, disk_free_gb: 100, workers: 2, trees_gb: [2, 2], ...over });
const read = (samples, over = {}) => readPressure(samples, { reserveGb: 8, diskFloorGb: 20, running: 2, now: T0, ...over });
const steady = [s(7), s(2)];

// ---- the reading ---------------------------------------------------------------------------------
{
  // 40 less the 8 kept, less 1 GB each for the two workers to reach 3 GB, at 3 GB a worker: 30 / 3.
  const clear = read(steady);
  t('AC3 clear: the room is what is left after the reserve and what the running workers may grow to', [clear.state, clear.fit], ['clear', 10]);
  t('AC3 the reserve is never handed out: 1 GB over it fits no worker', read([s(7), s(2, { mem_avail_gb: 11.9 })]).fit, 0);
  t('a worker started since the sample is counted at a whole worker', read(steady, { running: 3 }).fit, 9);

  const unknown = (samples, over) => { const r = read(samples, over); return [r.state, r.why]; };
  t('AC2 no sample is unknown', unknown([]), ['unknown', 'no sample in the last 15 minutes']);
  t('AC2 a sample over 15 minutes old is unknown', unknown([s(21), s(16)]), ['unknown', 'no sample in the last 15 minutes']);
  t('AC2 a sample from a clock far ahead is unknown', unknown([s(7), s(-60)])[0], 'unknown');
  t('AC2 each missing figure is unknown, by name', ['mem_avail_gb', 'swap_used_gb', 'disk_free_gb', 'trees_gb'].map((k) => unknown([s(7), s(2, { [k]: null })])),
    ['available memory', 'swap in use', 'free disk', "the workers' memory"].map((n) => ['unknown', `no reading of ${n}`]));
  t('AC2 a first sample says nothing of swap growth: unknown', unknown([s(2)])[0], 'unknown');
  t('AC2 nor does one whose only earlier sample is too old', unknown([s(30), s(2)])[0], 'unknown');

  const grew = read([s(12, { swap_used_gb: 1 }), s(7, { swap_used_gb: 1.4 }), s(2, { swap_used_gb: 2 })]);
  t('AC2 swap that grew 1 GB over the window is growing', [grew.state, grew.why], ['swap', 'swap in use grew 1 GB to 2 GB within 15 minutes']);
  t('swap in use but not growing is clear', read([s(7, { swap_used_gb: 6 }), s(2, { swap_used_gb: 6.2 })]).state, 'clear');
  t('memory under the reserve is short', read([s(7), s(2, { mem_avail_gb: 7 })]).why, '7 GB of memory available, under the 8 GB kept for you (host-reserve-gb)');
  t('disk under its floor is short, and no floor holds nothing', [read([s(7), s(2, { disk_free_gb: 12 })]).state, read([s(7), s(2, { disk_free_gb: 12 })], { diskFloorGb: 0 }).state], ['short', 'clear']);
}

// ---- the size of a worker --------------------------------------------------------------------------
{
  t('too few trees: the profile\'s 3 GB a worker', treeGb([s(2, { trees_gb: [1, 1] })]), 3);
  t('too few, one larger: the largest seen', treeGb([s(2, { trees_gb: [1, 5.5] })]), 5.5);
  const many = Array.from({ length: MIN_TREES * 5 }, (_, i) => s(i, { trees_gb: [(i + 1) / 10] }));
  t('enough trees: their 95th percentile, not the largest', treeGb(many), 9.5);
  t('a sample with no reading of the trees is passed over', treeGb([s(2, { trees_gb: null })]), 3);
}

// ---- the budget: freeze, reduce, and one slot back at a time ----------------------------------------
{
  const clear = (at) => ({ state: 'clear', at: `c${at}`, fit: 20 });
  const go = (prev, r, min, running = 4) => nextBudget(prev, r, { cap: 6, running, now: T0 + min * MIN });
  t('a first clear reading has no budget but the cap', go(null, clear(0), 0).budget, null);
  const blind = go(null, { state: 'unknown', at: null }, 0);
  t('AC3 unknown lowers the budget to the workers running, so once read again the slots come back one at a time', [blind.budget, go(blind, clear(5), 5, 0).budget, go(go(blind, clear(5), 5, 0), clear(20), 20, 0).budget], [4, 4, 5]);
  let b = go(null, { state: 'swap', at: 'a' }, 0);
  t('AC2 growing swap: one under the workers running', b.budget, 3);
  b = go(b, { state: 'swap', at: 'a' }, 1);
  t('AC2 the same sample read by another pass takes no second slot', b.budget, 3);
  b = go(b, { state: 'swap', at: 'b' }, 5);
  t('AC2 a new sample still growing takes one more', b.budget, 2);
  t('AC2 the budget never goes under 0', go({ budget: 0, sample_at: 'x' }, { state: 'swap', at: 'y' }, 0, 0).budget, 0);
  t('memory under the reserve: down to the workers running', go(null, { state: 'short', at: 'a' }, 0).budget, 4);

  const seen = [];
  for (let m = 10; m <= 75; m += 5) { b = go(b, clear(m), m); seen.push(b.budget); }
  t('AC3 clear readings every 5 minutes: one slot after each 15, then the cap', seen, [2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5, null, null]);
  const part = go(go({ budget: 2, sample_at: 'b' }, clear(0), 0), clear(10), 10);
  t('AC3 an unknown reading restarts the time', go(go(part, { state: 'unknown', at: null }, 12), clear(16), 16).budget, 2);
  t('AC3 so does a gap with no pass', go(part, clear(60), 60).budget, 2);
  t('AC3 a long clear time gives back one slot, not several', go({ budget: 2, clear_since: new Date(T0).toISOString(), seen_at: new Date(T0 + 20 * MIN).toISOString() }, clear(45), 45).budget, 3);
  t('a cap lowered since binds', nextBudget({ budget: 5, sample_at: 'b' }, clear(0), { cap: 3, running: 1, now: T0 }).budget, null);
  t('the recovery time is 15 minutes', RECOVER_MS, 15 * MIN);
}
{
  const clear = { state: 'clear', why: 'figures', fit: 5 };
  t('the room is the tighter of what fits and the budget', [pressureRoom(clear, null, 2).room, pressureRoom(clear, 3, 2).room, pressureRoom(clear, 1, 2).room], [5, 1, 0]);
  t('AC3 a recovering budget says so', pressureRoom(clear, 3, 2).line, 'host pressure: room for 1 more local worker(s): recovering at 3 local worker(s), one more after each 15 minutes of clear readings; the 2 running carry on');
  t('AC2 unknown: no start, even with none running', (({ room, held, line }) => [room, held, line])(pressureRoom({ state: 'unknown', why: 'no sample in the last 15 minutes' }, null, 0)),
    [0, true, 'host pressure: unknown, no sample in the last 15 minutes: no new local worker starts until it is read; the 0 running carry on']);
}

// ---- the pass's read, with its record in the machine folder ------------------------------------------
{
  const dir = scratch('host-pressure-');
  const put = (...samples) => writeFileSync(sampleFile(dir), samples.map((x) => `${JSON.stringify(x)}\n`).join(''));
  const now = (over = {}) => pressureNow({ get: (k) => (k === 'host-reserve-gb' ? over.raw ?? '8' : null), running: 4, cap: 6, diskFloorGb: 20, dir, now: T0, env: {}, ...over });
  const kept = () => JSON.parse(readFileSync(stateFile(dir), 'utf8')).budget;
  t('unset, 0 or a word: nothing is limited, and nothing is written', [now({ raw: '' }), now({ raw: '0' }), now({ raw: 'lots' }), existsSync(stateFile(dir))], [null, null, null, false]);
  t('the suites\' switch reads as unset', now({ env: { AUTOPILOT_MACHINE_LOAD: 'off' } }), null);
  t('AC2 with no sample file, nothing starts', (({ room, state }) => [room, state])(now()), [0, 'unknown']);
  put(s(7, { swap_used_gb: 0 }), s(2, { swap_used_gb: 3 }));
  t('AC2 a dry run reads the same and keeps nothing', [now({ dry: true }).room, kept()], [0, 4]);
  t('AC2 growing swap: no start, the budget is kept, and swap goes to the worker cap', (({ room, swapGb }) => [room, swapGb, kept()])(now()), [0, 3, 3]);
  put(s(7), s(2));
  t('AC3 clear again: still no start over the lowered budget', (({ room, state }) => [room, state, kept()])(now()), [0, 'clear', 3]);
  t('AC3 with a worker finished there is room for one within it', now({ running: 2 }).room, 1);
  writeFileSync(stateFile(dir), '{"budget": "many"}');
  t('a record that cannot be read holds, rather than giving the slots back', now().line, 'host pressure: unknown, its record cannot be kept (host-pressure.json holds no budget): no new local worker starts until it is read; the 4 running carry on');
  const blind = scratch('host-pressure-');
  mkdirSync(sampleFile(blind));
  t('samples that cannot be read hold, naming the error', now({ dir: blind }).line, 'host pressure: unknown, the load samples cannot be read (EISDIR): no new local worker starts until it is read; the 4 running carry on');
  rmSync(sampleFile(blind), { recursive: true });
  writeFileSync(sampleFile(blind), [s(7), s(2)].map((x) => `${JSON.stringify(x)}\n`).join(''));
  t('AC3 they lower the budget too, so the first clear reading does not give the whole cap back', (({ room, state }) => [room, state])(now({ dir: blind })), [0, 'clear']);
  t('AC3 a slot freed under that budget may be used', now({ dir: blind, running: 3 }).room, 1);
  t('a wrong value is refused by machine set and named by the profile check', [benchSettingError('host-reserve-gb', '0'), profileProblems({ sizing: { 'host-reserve-gb': { value: 'lots' } } })],
    ['`host-reserve-gb` is "0": want a number of GB over 0', ['`host-reserve-gb` is "lots": want a number of GB over 0; it reads as unset, so measured memory, swap and disk hold no start']]);
}

// ---- one owner per shared account ----------------------------------------------------------------
{
  const A = 'pool@example.test'; const B = 'own@example.test';
  const row = `${A} until 2027-01-04 owner Studio.local, ${B}`;
  t('AC1 the row reads an owner, and one with none as before', sharedAccountsOf(row).accounts, [{ account: A, until: Date.parse('2027-01-04T00:00:00Z'), owner: 'Studio.local' }, { account: B, until: null }]);
  t('AC1 an owner with no name does not read', sharedAccountsOf(`${A} owner`).problem != null, true);
  // A folder of its own, signed in to nothing: a Claude login with none is read from the real ~/.claude.json.
  const none = scratch('pool-login-');
  const login = (account) => ({ tool: 'opencode-go', name: 'x', dir: none, configDir: none, account });
  const at = (host, account = A, over = {}) => poolHold(over.raw ?? row, { ...login(account), tool: 'claude' }, { now: over.now ?? T0, host });
  const hosts = ['studio', 'laptop'];
  t('AC1 of two computers with the same row, exactly one may start on the account', hosts.map((h) => at(h) == null), [true, false]);
  t('AC1 the other is told who owns it', at('laptop'), `the shared account rule holds every spawn on this computer: shared-accounts gives ${A} to Studio.local, and this computer is laptop`);
  t('AC1 an account with no owner, or not in the row, holds neither', [B, 'else@example.test'].flatMap((a) => hosts.map((h) => at(h, a))), [null, null, null, null]);
  t('AC1 from the end date both may', hosts.map((h) => at(h, A, { now: Date.parse('2027-01-04T00:00:00Z') })), [null, null]);
  t('AC1 an account that cannot be read holds where another computer owns one', hosts.map((h) => at(h, null) == null), [true, false]);
  t('AC1 a row that names an owner but does not read holds both', hosts.map((h) => at(h, A, { raw: `${A} until soon owner studio` }) != null), [true, true]);
  t('a row with no owner that does not read holds neither, and unset holds nothing', [at('laptop', A, { raw: `${A} until soon` }), at('laptop', A, { raw: '' })], [null, null]);
  const need = (host, account, raw = row) => poolHold(raw, { ...login(account), tool: 'claude' }, { now: T0, host, needOwner: true });
  t('AC1 where capacity is measured, a shared account with no owner holds both, naming the fix', hosts.map((h) => need(h, B)),
    hosts.map(() => `the shared account rule holds every spawn on this computer: shared-accounts lists ${B} with no owner: add owner <computer> to it on each computer that shares it`));
  t('AC1 there too the named owner may start, an account not in the row is not held, and a row that does not read holds',
    [need('studio', A), need('laptop', 'else@example.test'), need('studio', A, `${A} until soon`) != null], [null, null, true]);
  t('names are compared without case or domain', [computerName('Studio.local'), computerName('STUDIO')], ['studio', 'studio']);
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
