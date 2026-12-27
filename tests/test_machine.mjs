// suite: machine profile (detection, sizing, §3b fallback)
// layer: L2
// The machine profile: hardware parsing from fixture output, the sizing rules, the profile file, and
// the §3b fallback through desk-env. Scratch directories only; nothing reads this computer.
import { TP_KIND } from './endpoint-test-row.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMac, parseLinux, propose, renderProfile, parseProfile, hardwareChanges, sizingChanges, countCpuList, rewrittenSizing, sizesProposed, sizingOverrides, isOverride, sizingSettingError, sizingWarnings, profileProblems, localDay, readProfile, benchSettingError, vendorOrderOf, removedRows } from '../desk/bin/machine.mjs';
import { applyCap } from '../desk/bin/pass/worker-cap-run.mjs';
import { scratch } from './scratch.mjs';
import { ENDPOINT_KINDS, OPENCODE_GO } from '../desk/bin/endpoint-subscriptions.mjs';

// The words vendor-fallback-order takes, as its refusal lists them: go, codex, then each other provider row's kind.
const VENDOR_WORDS = ((w) => `${w.slice(0, -1).join(', ')} and ${w.at(-1)}`)(['go', 'codex', ...ENDPOINT_KINDS.filter((k) => k !== OPENCODE_GO.kind)]);
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const sized = (hw) => Object.fromEntries(propose(hw).map((r) => [r.key, r]));

// ---- macOS: a 12-core 64 GB desktop (system_profiler, sysctl, sw_vers, df, pmset as they print)
const macMini = parseMac({
  systemProfiler: `Hardware:

    Hardware Overview:

      Model Name: Mac mini
      Model Identifier: Mac16,11
      Chip: Apple M4 Pro
      Total Number of Cores: 12 (8 performance and 4 efficiency)
      Memory: 64 GB
      System Firmware Version: 11881.41.5

Graphics/Displays:

    Apple M4 Pro:

      Chipset Model: Apple M4 Pro
      Type: GPU
      Bus: Built-In
      Total Number of Cores: 16
      Vendor: Apple (0x106b)
`,
  sysctl: 'hw.ncpu: 12\nhw.memsize: 68719476736\nhw.model: Mac16,11\nhw.perflevel0.physicalcpu: 8\nhw.perflevel1.physicalcpu: 4\nmachdep.cpu.brand_string: Apple M4 Pro\n',
  swVers: 'ProductName:\t\tmacOS\nProductVersion:\t\t15.1\nBuildVersion:\t\t24B83\n',
  df: 'Filesystem     1024-blocks      Used Available Capacity iused      ifree %iused  Mounted on\n/dev/disk3s1s1   971350180  10741680 430000000     3%  425798 4300000000    0%   /\n',
  pmset: "Now drawing from 'AC Power'\n",
  arch: 'arm64',
});
t('mac model', macMini.model, 'Mac mini (Mac16,11)');
t('mac chip', macMini.chip, 'Apple M4 Pro');
t('mac cores', macMini['cpu-cores'], 12);
t('mac performance cores', macMini['performance-cores'], 8);
t('mac efficiency cores', macMini['efficiency-cores'], 4);
t('mac gpu cores (not the CPU line)', macMini['gpu-cores'], 16);
t('mac memory from hw.memsize', macMini['memory-gb'], 64);
t('mac free disk', macMini['disk-free-gb'], 410);
t('mac os', macMini.os, 'macOS 15.1');
t('mac arch', macMini.arch, 'arm64');
t('mac on mains', macMini.battery, 'no');

const mini = sized(macMini);
t('desktop: sizes nothing for a CI runner', Object.keys(mini).filter((k) => k.startsWith('runner-')).join(), '');
t('desktop: ceiling is memory less the OS', `${mini['memory-ceiling-gb'].value} ${mini['memory-ceiling-gb'].why}`, '56 64 GB - 8 for the OS');
t('desktop: workers at 3 GB each', mini['autopilot-concurrency'].value, '9 / 18');
t('desktop: test cap = counted cores shared by the lock slots', `${mini['test-cap'].value} ${mini['test-cap'].why}`, '3 the 8 performance cores and 4 efficiency cores at 0.5 each, 10 counted, shared by 3 test lock slots');
t('desktop: 3 test lock slots (56 GB / 16 = 3, 8 + 4 / 2 = 10 cores / 3 = 3)', mini['test-lock-slots'].value, '3');
t('desktop: slots x test cap stays within the counted cores', Number(mini['test-lock-slots'].value) * Number(mini['test-cap'].value) <= 10, true);
t('desktop: typecheck lock timeout', mini['typecheck-lock-timeout-min'].value, '20');
t('desktop: pre-push lock timeout', mini['pre-push-lock-timeout-s'].value, '60');

// ---- macOS: a 10-core 32 GB laptop, read from sysctl alone (no system_profiler output)
const laptop = parseMac({
  sysctl: 'hw.ncpu: 10\nhw.memsize: 34359738368\nhw.model: MacBookPro18,3\nhw.perflevel0.physicalcpu: 8\nhw.perflevel1.physicalcpu: 2\nmachdep.cpu.brand_string: Apple M1 Pro\n',
  swVers: 'ProductName:\tmacOS\nProductVersion:\t14.6\n',
  df: 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1s1 488245288 9000000 209715200 5% /\n',
  pmset: "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=4653155)\t95%; discharging; 6:12 remaining present: true\n",
  arch: 'arm64',
});
t('laptop model from sysctl', laptop.model, 'MacBookPro18,3');
t('laptop chip from sysctl', laptop.chip, 'Apple M1 Pro');
t('laptop cores from sysctl', `${laptop['cpu-cores']} ${laptop['performance-cores']} ${laptop['efficiency-cores']}`, '10 8 2');
t('laptop gpu unknown without system_profiler', laptop['gpu-cores'], 'unknown');
t('laptop has a battery', laptop.battery, 'yes');
const lap = sized(laptop);
t('laptop: ceiling 32 - 8', lap['memory-ceiling-gb'].value, '24');
t('laptop: workers', lap['autopilot-concurrency'].value, '4 / 8');
t('laptop: test cap = 8 P-cores + 2 E-cores at half', lap['test-cap'].value, '9');
t('laptop: one test lock slot (24 GB / 16), so the test cap keeps every counted core', lap['test-lock-slots'].value, '1');
t('laptop: battery or mains sizes the same', JSON.stringify(propose({ ...laptop, battery: 'no' })), JSON.stringify(propose(laptop)));

// ---- an Intel Mac: one kind of core
const intel = parseMac({ systemProfiler: '      Model Name: MacBook Pro\n      Model Identifier: MacBookPro16,1\n      Processor Name: 6-Core Intel Core i7\n      Total Number of Cores: 6\n      Memory: 16 GB\n', arch: 'x64' });
t('intel chip', intel.chip, '6-Core Intel Core i7');
t('intel: all performance cores', `${intel['performance-cores']} ${intel['efficiency-cores']}`, '6 0');
t('intel: memory from system_profiler', intel['memory-gb'], 16);

// ---- Linux: a 16 GB machine
const small = parseLinux({
  cpuinfo: 'processor\t: 0\nvendor_id\t: AuthenticAMD\nmodel name\t: AMD Ryzen 7 5800U with Radeon Graphics\n',
  meminfo: 'MemTotal:       16303868 kB\nMemFree:         1234567 kB\nMemAvailable:    9000000 kB\n',
  nproc: '16\n', dmiProduct: 'ThinkPad T14 Gen 2a\n', osRelease: 'NAME="Ubuntu"\nPRETTY_NAME="Ubuntu 24.04.1 LTS"\n',
  df: 'Filesystem     1K-blocks     Used Available Use% Mounted on\n/dev/nvme0n1p2 490617784 90000000 375000000  20% /\n',
  powerSupplies: ['Mains\n', 'Battery\n'], procVersion: 'Linux version 6.8.0-45-generic', arch: 'x64',
});
t('linux model', small.model, 'ThinkPad T14 Gen 2a');
t('linux chip', small.chip, 'AMD Ryzen 7 5800U with Radeon Graphics');
t('linux memory', small['memory-gb'], 16);
t('linux cores, one kind', `${small['cpu-cores']} ${small['performance-cores']} ${small['efficiency-cores']}`, '16 16 0');
t('linux os', small.os, 'Ubuntu 24.04.1 LTS');
t('linux battery', small.battery, 'yes');
t('linux not wsl', small.wsl, 'no');
const sm = sized(small);
t('16 GB: ceiling', sm['memory-ceiling-gb'].value, '8');
t('16 GB: workers', sm['autopilot-concurrency'].value, '1 / 2');
t('16 GB: one test lock slot (8 GB / 16 rounds down, at least 1)', sm['test-lock-slots'].value, '1');

// ---- WSL: hybrid Intel P/E cores, and the 16 GB ceiling whatever the guest grant
const wsl = parseLinux({
  cpuinfo: 'model name\t: 13th Gen Intel(R) Core(TM) i7-13700H\n', meminfo: 'MemTotal:       25165824 kB\n',
  nproc: '24', cpuCore: '0-15\n', cpuAtom: '16-23\n', osRelease: 'PRETTY_NAME="Ubuntu 22.04.4 LTS"\n',
  df: 'Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/sdc 1055762868 50000000 900000000 6% /\n',
  procVersion: 'Linux version 5.15.153.1-microsoft-standard-WSL2 (root@x) #1 SMP', arch: 'x64',
});
t('wsl detected', wsl.wsl, 'yes');
t('wsl os marked', wsl.os, 'Ubuntu 22.04.4 LTS (WSL)');
t('wsl model', wsl.model, 'WSL virtual machine');
t('hybrid P/E split', `${wsl['performance-cores']} ${wsl['efficiency-cores']}`, '16 8');
const ws = sized(wsl);
t('wsl: ceiling 16', ws['memory-ceiling-gb'].value, '16');
t('wsl: test cap = 16 P-cores + 8 E-cores at half', ws['test-cap'].value, '20');
t('wsl: test lock slots bound by the 16 GB ceiling', ws['test-lock-slots'].value, '1');
t('cpu list', countCpuList('0-7,16-23'), 16);

// ---- test lock slots on 6 and 4 performance cores, and with the core count unknown
const slotsOf = (hw) => { const s = sized(hw); return `${s['test-lock-slots'].value} ${s['test-cap'].value}`; };
const box = (mem, perf) => ({ 'memory-gb': mem, 'cpu-cores': perf === 'unknown' ? 'unknown' : perf + 4, 'performance-cores': perf, wsl: 'no' });
t('64 GB, 6 P-cores: 2 slots of 3 test workers', slotsOf(box(64, 6)), '2 3');
t('16 GB, 6 P-cores: 1 slot keeps all 6', slotsOf(box(16, 6)), '1 6');
t('64 GB, 4 P-cores: 1 slot of 4', slotsOf(box(64, 4)), '1 4');
t('64 GB, cores unknown: 1 slot', sized(box(64, 'unknown'))['test-lock-slots'].value, '1');
t('no efficiency cores: as on P-cores alone', slotsOf({ ...box(64, 6), 'efficiency-cores': 0 }), '2 3');
t('efficiency cores unknown: as on P-cores alone', slotsOf({ ...box(64, 6), 'efficiency-cores': 'unknown' }), '2 3');
t('no efficiency cores: the reason names only the P-cores', sized({ ...box(64, 6), 'efficiency-cores': 0 })['test-cap'].why, 'the 6 performance cores, shared by 2 test lock slots');

// ---- efficiency cores count at half: 64 GB, 6 P-cores and 12 E-cores (an M5 Pro Mac mini)
const m5 = sized({ 'memory-gb': 64, 'cpu-cores': 18, 'performance-cores': 6, 'efficiency-cores': 12, wsl: 'no' });
t('6P + 12E: memory sets 3 slots (56 / 16 = 3; 6 + 12 / 2 = 12 cores / 3 = 4)', m5['test-lock-slots'].value, '3');
t('6P + 12E: test cap 12 counted cores / 3 slots', m5['test-cap'].value, '4');
t('6P + 12E: slots x test cap stays within the 12 counted cores', Number(m5['test-lock-slots'].value) * Number(m5['test-cap'].value) <= 12, true);
t('6P + 12E: the reason shows the count', m5['test-lock-slots'].why.includes('floor(12 cores / 3'), true);

// ---- the file round-trips, and detect reports only real hardware changes
const doc = renderProfile(macMini, propose(macMini), '2026-10-17');
const back = parseProfile(doc);
t('profile hardware value', back.hardware['memory-gb'].value, '64');
t('profile hardware date', back.hardware.chip.detected, '2026-10-17');
t('profile sizing value', back.sizing['autopilot-concurrency'].value, '9 / 18');
t('profile sizing reason', back.sizing['memory-ceiling-gb'].why, '64 GB - 8 for the OS');
t('no change against itself', hardwareChanges(back, macMini).length + sizingChanges(back, propose(macMini)).length, 0);
// A profile written while desk sized a CI runner: its runner rows still parse, and nothing reads them.
const oldRows = '| `runner-possible` | `yes` | old |\n| `runner-vm-memory-gb` | `24` | old |\n' +
  '| `runner-memory-reserved-gb` | `24` | old |\n| `runner-memory-floor-gb` | `8` | old |\n';
const oldDoc = doc.replace('| `autopilot-concurrency` |', `${oldRows}| \`autopilot-concurrency\` |`);
const oldBack = parseProfile(oldDoc);
t('an old profile with runner rows loads', `${oldBack.sizing['runner-possible'].value} ${oldBack.sizing['autopilot-concurrency'].value}`, 'yes 9 / 18');
t('an old profile\'s runner rows are no change', sizingChanges(oldBack, propose(macMini)).length, 0);
t('free disk drift is not a hardware change', hardwareChanges(back, { ...macMini, 'disk-free-gb': 300 }).length, 0);
const more = { ...macMini, 'memory-gb': 128 };
t('memory change reported', hardwareChanges(back, more).map((c) => `${c.key}:${c.was}->${c.now}`).join(), 'memory-gb:64->128');
t('memory change re-proposes', sizingChanges(back, propose(more)).some((c) => c.key === 'memory-ceiling-gb' && c.now === '120'), true);

// ---- desk-env: get/why, and the §3b fallback (a set repo row wins; no profile behaves as before)
// desk-env refuses its config writes inside an autopilot worker; these tests are not one.
delete process.env.DESK_AUTOPILOT_WORKER;
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-env-cli.mjs');
const T = scratch('desk-machine-');
const profile = join(T, 'machine.md');
// A stray park-after row, so the repo-only check below fails if the fallback ever reaches every id.
writeFileSync(profile, `${renderProfile(small, propose(small), '2026-10-17')}| \`park-after\` | \`99\` | stray |\n`);
const cfg = (rows) => { const p = join(T, `c${Math.random().toString(36).slice(2)}.md`); writeFileSync(p, `## 3b. Cost\n\n| Field | Recommended | Your setting |\n|---|---|---|\n${rows}\n`); return p; };
const env = (args, config, machine = profile) => {
  try {
    // A scratch lock directory: machine detect reads its waiting lock wrappers (DS-919).
    return execFileSync('node', [BIN, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, DESK_CONFIG: config, DESK_MACHINE: machine, HOME: T, DESK_LOCK_DIR: join(T, 'locks') } }).trim();
  } catch (e) { return `exit ${e.status}`; }
};
const todo = cfg('| Test worker cap under the test lock | `4` | `TODO` |\n| Memory ceiling for parallel work (GB) | `16` | `TODO` |');
const set = cfg('| Test worker cap under the test lock | `4` | `3` |\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |');
const absent = cfg('| Preferred dev-server port | `3000` | `3100` |');
t('machine get', env(['machine', 'get', 'memory-ceiling-gb'], absent), '8');
t('machine why', env(['machine', 'why', 'memory-ceiling-gb'], absent), '16 GB - 8 for the OS');
t('machine get hardware', env(['machine', 'get', 'memory-gb'], absent), '16');
t('machine get unknown key', env(['machine', 'get', 'nope'], absent), 'exit 3');
t('machine slot-fit is gone', env(['machine', 'slot-fit', '8', '24'], absent), 'exit 2');
t('TODO row falls back', env(['get', 'test-cap'], todo), '16');
t('TODO ceiling falls back', env(['get', 'memory-ceiling'], todo), '8');
t('absent row falls back', env(['get', 'concurrency'], absent), '1 / 2');
t('set row wins', env(['get', 'test-cap'], set), '3');
t('set concurrency wins', env(['get', 'concurrency'], set), '2 / 3');
t('the stray row is readable', env(['machine', 'get', 'park-after'], absent), '99');
t('a repo-only row never falls back', env(['get', 'park-after'], absent), 'exit 3');
t('machine --runner write is not a subcommand', env(['machine', '--runner', 'write'], absent), 'exit 2');
const missing = join(T, 'none.md');
t('no profile: TODO row stays unset', env(['get', 'test-cap'], todo, missing), 'exit 3');
t('no profile: machine get exits 3', env(['machine', 'get', 'memory-ceiling-gb'], absent, missing), 'exit 3');

// ---- the bench's cap and reserve: set once per computer, read back by the bench, kept on re-write
const quotaLine = (machine) => execFileSync('node', ['--input-type=module', '-e',
  `const q = await import(${JSON.stringify(join(dirname(BIN), 'bench-quota.mjs'))}); console.log(q.settingsLine(q.quotaSettings()));`],
{ encoding: 'utf8', env: { ...process.env, DESK_MACHINE: machine, HOME: T } }).trim();
const setErr = (pairs, machine = profile) => {
  try { execFileSync('node', [BIN, 'machine', 'set', ...pairs], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DESK_CONFIG: absent, DESK_MACHINE: machine, HOME: T } }); return 'exit 0'; }
  catch (e) { return `exit ${e.status}: ${e.stderr.trim()}`; }
};
t('bench unset: both read as unset', `${env(['machine', 'get', 'bench-cap-points'], absent)} ${env(['machine', 'get', 'bench-reserve-percent'], absent)}`, 'exit 3 exit 3');
const before = readFileSync(profile, 'utf8');
t('a non-number is refused, named', setErr(['bench-cap-points=10', 'bench-reserve-percent=lots']),
  'exit 1: nothing written: `bench-reserve-percent` is "lots": want a percentage of the weekly allowance from 0 to under 100');
t('a refused set stores nothing', readFileSync(profile, 'utf8') === before, true);
t('a key that is neither a bench setting nor a size is refused', setErr(['nope=4']).startsWith('exit 1: nothing written: `nope` is not a bench setting'), true);
t('machine set stores both', setErr(['bench-cap-points=10', 'bench-reserve-percent=25']), 'exit 0');
t('both read back', `${env(['machine', 'get', 'bench-cap-points'], absent)} ${env(['machine', 'get', 'bench-reserve-percent'], absent)}`, '10 25');
t('the sizes beside them are kept', env(['machine', 'get', 'memory-ceiling-gb'], absent), '8');
t('the bench reads them on its next start', quotaLine(profile), 'quota: cap 10 points of each weekly allowance, reserve 25%');
setErr(['bench-reserve-percent=30']);
const reread = parseProfile(readFileSync(profile, 'utf8'));
t('a changed value replaces its row', `${reread.sizing['bench-cap-points'].value} ${reread.sizing['bench-reserve-percent'].value} ${Object.keys(reread.sizing).filter((k) => k.startsWith('bench-')).length}`, '10 30 2');
const rewritten = parseProfile(renderProfile(small, rewrittenSizing(reread, propose(small)), '2026-11-07'));
t('a re-proposed profile keeps the bench rows', `${rewritten.sizing['bench-cap-points']?.value} ${rewritten.sizing['bench-reserve-percent']?.value}`, '10 30');

// ---- a proposed size set by hand is an override: stored with its reason, kept by detect and write
const ov = join(T, 'override.md');
writeFileSync(ov, readFileSync(profile, 'utf8'));
const ovBefore = readFileSync(ov, 'utf8');
t('a bad size is refused, named', setErr(['test-lock-slots=0'], ov), 'exit 1: nothing written: `test-lock-slots` is "0": want a whole number of slots, 1 or more');
t('a bad concurrency is refused', setErr(['autopilot-concurrency=4 / 2'], ov).startsWith('exit 1: nothing written: `autopilot-concurrency`'), true);
t('--reason with no text is refused', setErr(['test-lock-slots=3', '--reason'], ov).startsWith('exit 1: nothing written: --reason'), true);
t('a refused size stores nothing', readFileSync(ov, 'utf8') === ovBefore, true);
t('clearing a size that is no override is refused', setErr(['test-cap='], ov), 'exit 1: nothing written: `test-cap` holds no override to clear');
t('machine set test-lock-slots=3 is written', setErr(['test-lock-slots=3', '--reason', 'measured: 3 suites fit'], ov), 'exit 0');
t('machine set reads the override back from the file', env(['machine', 'set', 'test-lock-slots=3', '--reason', 'measured: 3 suites fit'], absent, ov).split('\n').pop(), '  test-lock-slots: 3 (override: measured: 3 suites fit)');
t('the override reads back',`${env(['machine', 'get', 'test-lock-slots'], absent, ov)} | ${env(['machine', 'why', 'test-lock-slots'], absent, ov)}`, '3 | override: measured: 3 suites fit');
t('with no reason, the override says it was set by hand', `${setErr(['test-cap=6'], ov)} ${env(['machine', 'why', 'test-cap'], absent, ov)}`, 'exit 0 override: set by hand with desk-env machine set');
const ovProfile = parseProfile(readFileSync(ov, 'utf8'));
t('the bench rows beside the override are kept', `${ovProfile.sizing['bench-cap-points']?.value} ${Object.keys(ovProfile.sizing).filter((k) => k === 'test-lock-slots').length}`, '10 1');
t('an override is no change to re-propose', sizingChanges(ovProfile, propose(small)).map((c) => c.key).join(), '');
t('an override is listed as one', sizingOverrides(ovProfile, propose(small)).map((o) => `${o.key}:${o.value}<-${o.proposed}`).join(), 'test-cap:6<-16,test-lock-slots:3<-1');
const reWritten = parseProfile(renderProfile(small, rewrittenSizing(ovProfile, propose(small)), '2026-11-15'));
t('a re-write keeps each override', `${reWritten.sizing['test-lock-slots'].value} ${reWritten.sizing['test-cap'].value} ${isOverride(reWritten.sizing['test-lock-slots'])}`, '3 6 true');
const dropped = parseProfile(renderProfile(small, rewrittenSizing(ovProfile, propose(small), ['test-cap']), '2026-11-15'));
t('a re-write drops only the override named', `${dropped.sizing['test-cap'].value} ${isOverride(dropped.sizing['test-cap'])} ${dropped.sizing['test-lock-slots'].value}`, '16 false 3');
t('DS-977 a re-write proposes test-lock-max and admit-run-load from the overrides it keeps, so the ceiling is never under the floor',
  `${reWritten.sizing['test-lock-max'].value} ${reWritten.sizing['admit-run-load'].value} ${isOverride(reWritten.sizing['test-lock-max'])} [${profileProblems(reWritten).join(' | ')}]`, '3 6 false []');
t('DS-977 a dropped override leaves the row it was followed by at the proposal', dropped.sizing['admit-run-load'].value, '16');
const lightOv = rewrittenSizing({ sizing: { 'light-lock-slots': { value: '2', why: 'override: measured' } } }, propose(small));
t('DS-977 a re-write proposes light-lock-max from a kept light-lock-slots override', lightOv.find((s) => s.key === 'light-lock-max')?.value, '2');
t('DS-977 a profile row written TODO is one that does not read', profileProblems({ sizing: { 'admit-max-load': { value: 'TODO' } } })[0]?.startsWith('`admit-max-load` is "TODO"'), true);
t('clearing an override puts the proposal for the recorded hardware back', `${setErr(['test-cap='], ov)} ${env(['machine', 'get', 'test-cap'], absent, ov)} ${env(['machine', 'why', 'test-cap'], absent, ov)}`, 'exit 0 16 the 16 performance cores');
// detect and write size from this computer, so the override is one more slot than it proposes: an
// override equal to the proposal would read as no change whether or not it is kept.
const hostSlots = Number(env(['machine', 'propose'], absent, ov).match(/^test-lock-slots\s+(\d+)/m)?.[1]);
t('this computer proposes a slot count', Number.isInteger(hostSlots), true);
const pinned = String(hostSlots + 1);
t('an override this computer does not propose is written', setErr([`test-lock-slots=${pinned}`, '--reason', 'measured'], ov), 'exit 0');
const detected = env(['machine', 'detect'], absent, ov);
t('detect lists the override as one', detected.includes('overrides kept') && detected.includes(`  test-lock-slots: ${pinned} (the rules propose ${hostSlots})`), true);
t('detect does not list the override as a change', /^ {2}test-lock-slots: \d+ ->/m.test(detected), false);
t('write refuses to drop what is no override', env(['machine', 'write', '--drop-override', 'bench-cap-points'], absent, ov), 'exit 1');
const wrote = env(['machine', 'write'], absent, ov);
t('write names the override it kept', wrote.includes(`kept override test-lock-slots: ${pinned}`), true);
t('write keeps the override', `${env(['machine', 'get', 'test-lock-slots'], absent, ov)} ${env(['machine', 'why', 'test-lock-slots'], absent, ov)}`, `${pinned} override: measured`);
const dropWrote = env(['machine', 'write', '--drop-override', 'test-lock-slots'], absent, ov);
t('write --drop-override drops it', `${dropWrote.includes('dropped override test-lock-slots')} ${isOverride(parseProfile(readFileSync(ov, 'utf8')).sizing['test-lock-slots'])}`, 'true false');
const fromSet = join(T, 'override-only.md');
t('with no profile, a size override starts one', `${setErr(['test-lock-slots=2'], fromSet)} ${sizesProposed(parseProfile(readFileSync(fromSet, 'utf8')))}`, 'exit 0 false');
const detectedOnly = env(['machine', 'detect'], absent, fromSet);
t('detect lists an override in a profile with no sizes proposed yet', `${detectedOnly.includes('  test-lock-slots: 2 (the rules propose')} ${detectedOnly.includes('no sizes proposed')}`, 'true true');
t('and clearing it there removes the row', `${setErr(['test-lock-slots='], fromSet)} ${env(['machine', 'get', 'test-lock-slots'], absent, fromSet)}`, 'exit 0 exit 3');

t('with no profile, the bench keeps its defaults', quotaLine(missing), 'quota: cap 10 points of each weekly allowance, reserve 25% (the defaults: neither is set on this computer)');
const fresh = join(T, 'fresh.md');
t('a refused set with no profile writes no file', `${setErr(['bench-cap-points=ten'], fresh).startsWith('exit 1: nothing written')} ${existsSync(fresh)}`, 'true false');
t('with no profile, machine set stores both', setErr(['bench-cap-points=12', 'bench-reserve-percent=20'], fresh), 'exit 0');
const started = parseProfile(readFileSync(fresh, 'utf8'));
t('the started profile holds only the bench rows', `${Object.keys(started.hardware).length} ${Object.keys(started.sizing).join()}`, '0 bench-cap-points,bench-reserve-percent');
t('the bench reads them from it on its next start', quotaLine(fresh), 'quota: cap 12 points of each weekly allowance, reserve 20%');
t('no sizes are proposed from it', sizesProposed(started), false);
t('a §3b TODO row still has nothing to fall back to', env(['get', 'test-cap'], todo, fresh), 'exit 3');
t('detect still offers the proposal', env(['machine', 'detect'], absent, fresh).includes('no sizes proposed'), true);
const proposedOver = parseProfile(renderProfile(small, rewrittenSizing(started, propose(small)), '2026-11-08'));
t('a later write keeps the bench rows and proposes the sizes', `${sizesProposed(proposedOver)} ${proposedOver.sizing['bench-cap-points']?.value} ${proposedOver.sizing['memory-ceiling-gb']?.value}`, 'true 12 8');

// lease-kinds, the lease broker's per-kind lever, is a Sizing row set by machine set.
const kinds = join(T, 'lease-kinds.md');
t('machine set stores a lease-kinds row', setErr(['lease-kinds=port=on slot=shadow,merge=off'], kinds), 'exit 0');
t('it reads back whole', env(['machine', 'get', 'lease-kinds'], absent, kinds), 'port=on slot=shadow,merge=off');
t('DS-908 AC17: machine set refuses an entry it does not know, naming it',
  setErr(['lease-kinds=port=on sockets=on'], kinds).startsWith('exit 1: nothing written: `lease-kinds` names an entry it does not know: "sockets=on": want <kind>=<mode> entries'), true);
t('and an empty row', setErr(['lease-kinds='], kinds).startsWith('exit 1: nothing written: `lease-kinds` is empty'), true);
t('and a value broken across lines, which the row would cut short', setErr(['lease-kinds=port=on\nslot=on'], kinds), 'exit 1: nothing written: `lease-kinds` holds a line break: give it on one line');
const handEdited = join(T, 'lease-kinds-bad.md');
writeFileSync(handEdited, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `lease-kinds` | `port=maybe sockets=on slot=on` | by hand |\n');
t('DS-908 AC17: the profile check names each entry a hand-edited row holds that it does not know',
  env(['machine', 'detect'], absent, handEdited).includes('`lease-kinds` names entries it does not know: "port=maybe", "sockets=on"'), true);
t('a good row is no problem to detect', env(['machine', 'detect'], absent, kinds).includes('cannot read'), false);
// DS-919 AC4: the proposal shows the lease-kinds row with every kind on, and why.
const leaseRow = sized(small)['lease-kinds'];
t('DS-919 AC4 the proposal makes a lease-kinds row with every kind on', leaseRow?.value, 'port=on,slot=on,preview-build=on,merge=on,mem=on');
t('DS-919 AC4 its why says what on does and how to turn one back', /waits or is refused rather than sharing it; desk-env machine set lease-kinds=<kind>=shadow \(or off\) turns one back/.test(leaseRow?.why ?? ''), true);
t('DS-919 AC4 machine propose prints it', env(['machine', 'propose'], absent, missing).split('\n').some((l) => /^lease-kinds +port=on,slot=on,preview-build=on,merge=on,mem=on /.test(l)), true);
t('DS-919 AC4 the proposed row passes the check machine set makes', benchSettingError('lease-kinds', leaseRow?.value), null);
// The row is the person's lever: a re-write keeps what they set, and it is never drift to re-propose.
const setKinds = { hardware: { model: { value: 'x' } }, sizing: { 'lease-kinds': { value: 'merge=shadow', why: 'off, shadow or on for each lease kind' } } };
t('DS-919 a re-write keeps the lease-kinds row the profile holds', rewrittenSizing(setKinds, propose(small)).find((s) => s.key === 'lease-kinds')?.value, 'merge=shadow');
t('DS-919 a profile without one gets every kind on', rewrittenSizing({ sizing: {} }, propose(small)).find((s) => s.key === 'lease-kinds')?.value, 'port=on,slot=on,preview-build=on,merge=on,mem=on');
t('DS-919 a set lease-kinds row is no change to re-propose', sizingChanges(setKinds, propose(small)).map((c) => c.key).join(), '');
// light-express-lane, the light lock's express lane, is a Sizing row set by machine set: on or off.
const lane = join(T, 'express-lane.md');
t('DS-980 machine set stores light-express-lane on, and it reads back', `${setErr(['light-express-lane=on'], lane)} ${env(['machine', 'get', 'light-express-lane'], absent, lane)}`, 'exit 0 on');
t('DS-980 and refuses a value that is not on or off', setErr(['light-express-lane=yes'], lane), 'exit 1: nothing written: `light-express-lane` is "yes": want on or off');
t('DS-980 the profile check names a hand-edited express lane row that does not read',
  profileProblems({ sizing: { 'light-express-lane': { value: 'maybe' } } }).join(' | '), '`light-express-lane` is "maybe": want on or off; the express lane stays off');

// ---- DS-977: headroom admission's rows
// AC14: 18 CPU cores in all (10 performance, 8 efficiency), which size test-cap 4 and test-lock-slots 3.
const eighteen = { 'memory-gb': 64, 'cpu-cores': 18, 'performance-cores': 10, 'efficiency-cores': 8, wsl: 'no' };
const e18 = sized(eighteen);
t('DS-977 AC14 the machine sizes test-cap 4 and test-lock-slots 3', `${e18['test-cap'].value} ${e18['test-lock-slots'].value}`, '4 3');
t('DS-977 AC14 the admission rows proposed', ['lock-admission', 'light-lock-slots', 'light-lock-max', 'test-lock-max', 'admit-max-load', 'admit-run-load', 'admit-reserve-gb', 'heavy-run-gb', 'light-run-gb', 'admit-max-pressure', 'admit-ramp-s'].map((k) => `${k}=${e18[k]?.value}`).join(' '),
  'lock-admission=off light-lock-slots=1 light-lock-max=1 test-lock-max=3 admit-max-load=30 admit-run-load=4 admit-reserve-gb=8 heavy-run-gb=16 light-run-gb=16 admit-max-pressure=2 admit-ramp-s=90');
// lease-kinds is a lever machine set stores as it does the bench rows, not an override: its own check is benchSettingError.
t('DS-977 AC14 each proposed row passes its own check, as an override must', propose(eighteen).filter((s) => (s.key === 'lease-kinds' ? benchSettingError : sizingSettingError)(s.key, s.value)).map((s) => s.key).join(), '');
t('DS-977 AC14 the proposal itself warns of nothing', sizingWarnings(propose(eighteen), eighteen).length, 0);
// AC15: ceilings whose test workers pass twice the counted cores (10 + 8 / 2 = 14) are warned of, by name.
const over = propose(eighteen).map((s) => (s.key === 'test-lock-max' ? { ...s, value: '7' } : s));
t('DS-977 AC15 (test-lock-max 7 + light-lock-max 1) x test-cap 4 = 32 over twice 14 counted cores warns, naming the rows', sizingWarnings(over, eighteen).join(),
  '(`test-lock-max` 7 + `light-lock-max` 1) x `test-cap` 4 is 32 test workers at the ceilings, more than twice the 14 counted cores (efficiency cores at 0.5)');
t('DS-977 AC15 at exactly twice, no warning', sizingWarnings(propose(eighteen).map((s) => (s.key === 'test-lock-max' ? { ...s, value: '6' } : s)), eighteen).length, 0);
// AC13: each broken admission row is named by the profile check, with what it wants.
const admitBad = join(T, 'admission-bad.md');
writeFileSync(admitBad, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `test-lock-slots` | `3` | t |\n| `test-cap` | `4` | t |\n| `lock-admission` | `maybe` | t |\n| `light-lock-slots` | `0` | t |\n| `test-lock-max` | `2` | t |\n| `admit-ramp-s` | `soon` | t |\n');
const badDetect = env(['machine', 'detect'], absent, admitBad);
t('DS-977 AC13 the check names each admission row and what it wants, and that the locks grant as with it off', [
  '`lock-admission` is "maybe": want off, shadow or on; the locks grant as with `lock-admission` off',
  '`light-lock-slots` is "0": want a whole number of slots, 1 or more',
  '`admit-ramp-s` is "soon": want a whole number of seconds',
  '`test-lock-max` is "2": want a whole number of slots, at least `test-lock-slots` (3)',
].filter((l) => !badDetect.includes(l)).join(' | '), '');
const lightMax = join(T, 'admission-light-max.md');
writeFileSync(lightMax, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `light-lock-slots` | `2` | t |\n| `light-lock-max` | `1` | t |\n');
t('DS-977 AC13 a light-lock-max below light-lock-slots is named', env(['machine', 'detect'], absent, lightMax).includes('`light-lock-max` is "1": want a whole number of slots, at least `light-lock-slots` (2)'), true);
t('DS-977 AC13 a profile with no admission rows has no admission problem', profileProblems(parseProfile(renderProfile(small, propose(small).filter((s) => !s.key.startsWith('admit') && !s.key.includes('lock-max') && s.key !== 'lock-admission' && s.key !== 'light-lock-slots'), '2026-11-22'))).join(' | '), '');
t('DS-987 machine set takes lock-admission shadow and on, and refuses another word', ['shadow', 'on', 'maybe'].map((v) => setErr([`lock-admission=${v}`], join(T, 'admission-set.md'))).join(' | '),
  'exit 0 | exit 0 | exit 1: nothing written: `lock-admission` is "maybe": want off, shadow or on');
// DS-987 AC14: a profile with lock-admission on, its rows as proposed, passes the profile check.
const onProfile = join(T, 'admission-on.md');
writeFileSync(onProfile, renderProfile(eighteen, propose(eighteen).map((s) => (s.key === 'lock-admission' ? { ...s, value: 'on' } : s.key === 'light-lock-max' ? { ...s, value: '3' } : s)), '2026-11-23'));
t('DS-987 AC14 a machine profile with lock-admission on passes the profile check', `${parseProfile(readFileSync(onProfile, 'utf8')).sizing['lock-admission']?.value} [${profileProblems(parseProfile(readFileSync(onProfile, 'utf8'))).join(' | ')}]`, 'on []');
t('DS-987 AC14 and machine detect names no admission row', /lock-admission|light-lock|admit-/.test(env(['machine', 'detect'], absent, onProfile).split('\n').filter((l) => /want /.test(l)).join('\n')), false);

// DS-1062 desk-env machine calibrate on fixture readings: AC4 writes nothing, AC1 writes both rows, dated.
{
  const calMachine = join(T, 'machine-cal.md');
  const start = '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `person-use` | `on` | test |\n';
  writeFileSync(calMachine, start);
  const ps = join(T, 'ps-cal.txt');
  // An IDE and a browser (3 GB, 1 core between them), as `ps -axo pid,ppid,rss,%cpu,command` prints them.
  writeFileSync(ps, ['  100     1 2097152 40.0 /Applications/IDE.app/ide', '  101     1 1048576 60.0 /usr/bin/browser --tab'].join('\n'));
  const idle = join(T, 'idle-cal.txt');
  const cal = (...args) => {
    try { return { code: 0, out: execFileSync('node', [BIN, 'machine', 'calibrate', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DESK_CONFIG: absent, DESK_MACHINE: calMachine, HOME: T, AUTOPILOT_PERSON_USE_PS: ps, AUTOPILOT_PERSON_IDLE: idle } }) }; }
    catch (e) { return { code: e.status, out: `${e.stdout}${e.stderr}` }; }
  };
  writeFileSync(idle, 'none\n');
  const blind = cal('--minutes', '0.001', '--every', '0.01');
  t('DS-1062 AC4 no idle time: the command says so, exits 3 and writes nothing',
    JSON.stringify([blind.code, /nothing written: cannot tell idle time/.test(blind.out), readFileSync(calMachine, 'utf8') === start]), JSON.stringify([3, true, true]));
  writeFileSync(idle, '600\n');
  const ok = cal('--minutes', '0.001', '--every', '0.01');
  const sizing = readProfile(calMachine).sizing;
  t('DS-1062 AC1 the command writes both rows from the median plus the margin, with today\'s date',
    JSON.stringify([ok.code, sizing['person-baseline-gb']?.value, sizing['person-baseline-cpu']?.value, sizing['person-baseline-gb']?.why.startsWith(`calibrated ${localDay()}: median 3 GB of `), sizing['person-use']?.value]),
    JSON.stringify([0, '3.5', '1.3', true, 'on']));
  t('DS-1062 a bad flag is refused before sampling', cal('--margin', '100').code, 2);
}
// ---- the vendor fallback: its order row, and desk-env subscription fallback
t('vendor order unset is go,codex', vendorOrderOf(undefined).order.join(), 'go,codex');
t('vendor order keeps the order given', vendorOrderOf(' Codex, go ').order.join(), 'codex,go');
t('vendor order none is empty', vendorOrderOf('none').order.length, 0);
t('vendor order refuses claude', /Claude is always first/.test(vendorOrderOf('claude,go').problem), true);
t('vendor order refuses a vendor twice', /go is named twice: one subscription per vendor/.test(vendorOrderOf('go,go').problem), true);
t('vendor order refuses another word, reading as go,codex', `${/"kimi" is not a vendor/.test(vendorOrderOf('kimi').problem)} ${vendorOrderOf('kimi').order.join()}`, 'true go,codex');
t('DS-1765 vendor order takes an endpoint provider by its row\'s kind', JSON.stringify(vendorOrderOf(`${TP_KIND}, go,codex`)), JSON.stringify({ order: [TP_KIND, 'go', 'codex'], problem: null }));
t('DS-1765 AC4 a word that is neither a provider nor codex is refused, naming the words it takes', vendorOrderOf('kimi,go').problem, `\`vendor-fallback-order\` is "kimi,go": "kimi" is not a vendor desk falls back to: list ${VENDOR_WORDS}, or none`);
t('DS-1765 the words it takes are go, codex, then each other provider row, the test row last', VENDOR_WORDS.startsWith('go, codex, ') && VENDOR_WORDS.endsWith(` and ${TP_KIND}`) && !VENDOR_WORDS.includes('opencode-go'), true);
t('DS-1765 AC4 OpenCode Go keeps its word: its kind is not one', /"opencode-go" is not a vendor/.test(vendorOrderOf('opencode-go').problem), true);
t('DS-1765 AC4 the machine config check refuses it too', (benchSettingError('vendor-fallback-order', 'kimi') ?? '').includes(`list ${VENDOR_WORDS}, or none`), true);
t('vendor-fallback is an on/off lever', benchSettingError('vendor-fallback', 'yes') != null && benchSettingError('vendor-fallback', 'on') == null, true);
t('vendor-fallback-order is checked as the order', benchSettingError('vendor-fallback-order', 'go,go') != null && benchSettingError('vendor-fallback-order', 'codex') == null, true);
t('a hand-edited order row is a profile problem', profileProblems({ sizing: { 'vendor-fallback-order': { value: 'claude' } } }).some((p) => /the order reads as go,codex/.test(p)), true);
// A profile still holding the removed paused-login-move row is told it is ignored, and why
// (desk-env machine detect prints these lines); it is no profile problem.
{
  const held = { sizing: { 'paused-login-move': { value: 'on' }, 'job-tokens': { value: 'on' } } };
  const [line] = removedRows(held);
  t('DS-1838 AC3 the removed row is named, with why and how to take it out', [removedRows(held).length, line.startsWith('`paused-login-move` was removed 2026-12-21 (DS-1838): moving a worker paused at a usage limit to another Claude login circumvents usage limits'), line.endsWith('. It is ignored; desk-env machine set paused-login-move= takes it out')].join(' '), '1 true true');
  t('DS-1838 AC3 it is no profile problem, and a profile without it names nothing', JSON.stringify([profileProblems(held), removedRows({ sizing: { 'job-tokens': { value: 'on' } } })]), '[[],[]]');
}
{
  const fbMachine = join(T, 'fallback-machine.md');
  const subsRoot = join(T, 'no-subscriptions');
  const fb = (...a) => { try { return { code: 0, out: execFileSync('node', [BIN, 'subscription', 'fallback', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DESK_CONFIG: join(T, 'absent.md'), DESK_CONFIG_ROOT: subsRoot, DESK_MACHINE: fbMachine, HOME: T } }).trim() }; } catch (e) { return { code: e.status, out: String(e.stderr).trim() }; } };
  t('fallback says when the pass acts on it, naming no Claude fallback row', /^the pass acts on it at a real Claude usage limit, for repos that code on the Claude default: new coding work only, and paused workers to an endpoint provider only, never Codex$/m.test(fb().out) && !/fallback row/.test(fb().out), true);
  const first = (r) => r.out.split('\n')[0];
  t('fallback is off when unset, keeping the default order', first(fb()), 'fallback: off; when Claude is full, its repos wait for the reset (order kept: go,codex)');
  t('fallback codex,go turns it on in that order, naming each one used or skipped', /^fallback: when Claude is full, new coding work goes to (#\d+ )?Codex.*, then OpenCode Go \(none on this computer, so skipped\), then waits$/.test(first(fb('codex,go'))), true);
  t('fallback off keeps the order', first(fb('off')), 'fallback: off; when Claude is full, its repos wait for the reset (order kept: codex,go)');
  t('fallback on brings the order back', /goes to (#\d+ )?Codex.*, then OpenCode Go/.test(fb('on').out), true);
  const held = readFileSync(fbMachine, 'utf8');
  for (const [v, why] of [['go,go', 'go is named twice'], ['claude,go', 'Claude is always first'], ['kimi', '"kimi" is not a vendor']]) {
    const r = fb(v);
    t(`fallback ${v} is refused, nothing written`, `${r.code} ${r.out.includes(why)} ${/nothing changed/.test(r.out)} ${readFileSync(fbMachine, 'utf8') === held}`, '4 true true true');
  }
  t('fallback none leaves no vendor', first(fb('none')), 'fallback: on, but no vendor is listed, so when Claude is full its repos wait for the reset');
}

// DS-1725 every writer of the profile holds one lock from its read to its write. Another process plays
// the first writer: it takes the lock, reads the profile, waits 2s and writes its row from what it
// read. A second writer started meanwhile keeps that row, and the first writer keeps its own.
{
  const B = dirname(BIN);
  const holder = (file, row) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      const { tryLock, unlock, sleepSync } = await import(${JSON.stringify(join(B, 'dir-lock.mjs'))});
      const M = await import(${JSON.stringify(join(B, 'machine.mjs'))});
      const { readFileSync, writeFileSync } = await import('node:fs');
      const f = ${JSON.stringify(file)};
      if (tryLock(M.profileLockPath(f)) !== true) process.exit(4);
      const text = readFileSync(f, 'utf8');
      console.log('held');
      sleepSync(2000);
      writeFileSync(f, M.setSizingRows(text, [${JSON.stringify(row)}]));
      unlock(M.profileLockPath(f));`], { stdio: ['ignore', 'pipe', 'inherit'] });
    return { held: new Promise((res) => child.stdout.once('data', res)), exited: new Promise((res) => child.on('exit', res)) };
  };
  const start = '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `autopilot-concurrency` | `2 / 4` | test |\n';
  const values = (file, keys) => { const s = readProfile(file)?.sizing ?? {}; return keys.map((k) => s[k]?.value ?? null); };

  const one = join(T, 'machine-lock-set.md');
  writeFileSync(one, start);
  const a = holder(one, { key: 'bench-reserve-percent', value: '20', why: 'test' });
  await a.held;
  const wrote = setErr(['bench-cap-points=10'], one);
  t('DS-1725 AC1 AC3 machine set during another write keeps both rows',
    JSON.stringify([wrote,await a.exited, ...values(one, ['bench-reserve-percent', 'bench-cap-points', 'autopilot-concurrency'])]),
    JSON.stringify(['exit 0', 0, '20', '10', '2 / 4']));

  const two = join(T, 'machine-lock-cap.md');
  writeFileSync(two, start);
  const b = holder(two, { key: 'bench-cap-points', value: '12', why: 'test' });
  await b.held;
  const report = { recovered: [] };
  applyCap({ profilePath: two, prev: null, state: { def: 2, last: { to: 3 } }, change: { from: 4, to: 3, why: 'test', figures: 'test' }, passAt: '2026-12-16T10:00:00Z', repo: null, report });
  t('DS-1725 AC2 AC3 the pass\'s worker-cap write during another write keeps both rows',
    JSON.stringify([report.recovered, await b.exited, ...values(two, ['bench-cap-points', 'autopilot-concurrency'])]),
    JSON.stringify([['worker cap: lowered 4 → 3, test (test)'], 0, '12', '2 / 3']));
}
rmSync(T, { recursive: true, force: true });

console.log(fails ? `${fails} FAILED` : 'machine: all checks passed');
process.exit(fails ? 1 : 0);
