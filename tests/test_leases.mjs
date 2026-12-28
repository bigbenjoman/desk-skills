// suite: leases (desk-env lease: acquire, refuse, wait, release, list, a lease lapsing when its owner exits or its time is up, shadow and off kinds, renew, Claude-session owners, force-release and reset)
// layer: L2
// budget: 75 DS-2071 (63 CPU s on a loaded M5 Mac with the 40-process contention case, 2026-12-28)
// covers: desk/bin/leases.mjs desk/bin/dir-lock.mjs desk/bin/slot-lease.mjs desk/bin/suite-wait.mjs skills/desk-pr/SKILL.md skills/desk-pr/references/opening.md skills/desk-autopilot/references/worker-contract-stage-5.md skills/desk-autopilot/references/merging.md
// The real CLI against a scratch lease directory, with real child processes as owners. A reused pid is
// a live owner whose recorded start time is a fixture, and a lease's age is set by rewriting its times.
// Every kind is on unless a case says otherwise (with no lease-kinds row, every kind is on: DS-919).
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { STORE_LOCK_MAX_AGE_MS, advanceRequests, capacities, claudeAncestor, declineOffers, dropRequests, kindMode, leaseCli, listRow, olderWaiters, poolOf, release, releasePreviews, resumableRequests, sampleLoad, slotPools, startTimes, tryAcquire, waitFields } from '../desk/bin/leases.mjs';
import { decidePrStatus } from '../desk/bin/pass/pr-status.mjs';
import { latestPerCheck, normaliseRollup } from '../desk/bin/gate.mjs';
import { previewLabel, psRows } from '../desk/bin/desk-env.mjs';
import { lockFileHolders } from '../desk/bin/suite-wait.mjs';
import { recordedCommit } from '../desk/bin/installed.mjs';
import { profileProblems } from '../desk/bin/machine.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => {
  const g = typeof got === 'string' ? got : JSON.stringify(got); const w = typeof want === 'string' ? want : JSON.stringify(want);
  const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`);
};
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const S = scratch('leases-');
let n = 0;
// A machine profile holding these Sizing rows, its path returned.
const machineWith = (rows) => {
  const p = join(S, `machine-${n++}.md`);
  writeFileSync(p, `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n${Object.entries(rows).map(([k, v]) => `| \`${k}\` | \`${v}\` | test |`).join('\n')}\n`);
  return p;
};
const ALL_ON = 'port=on slot=on preview-build=on merge=on mem=on';
const ON = machineWith({ 'lease-kinds': ALL_ON });
const NO_MACHINE = join(S, 'no-machine.md');
const env = (extra = {}) => {
  // A scratch lock directory, so no real lock wrapper waiting on this machine turns the slot kind to shadow.
  const e = { ...process.env, HOME: S, DESK_MACHINE: ON, DESK_CONFIG: join(S, 'none.md'), DESK_LOCK_DIR: join(S, 'locks'), ...extra };
  delete e.DESK_TEST_LOCK_SLOTS;
  return { ...e, ...extra };
};
// A fresh lease directory per case.
const fresh = () => join(S, `d${n++}`);
const cli = (dir, args, extra = {}) => {
  const r = spawnSync(process.execPath, [join(root, 'desk/bin/leases.mjs'), ...args], { encoding: 'utf8', env: env({ DESK_LEASE_DIR: dir, ...extra }) });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
// The same through desk-env's passthrough.
const deskEnv = (dir, args) => {
  const r = spawnSync(process.execPath, [join(root, 'desk/bin/desk-env-cli.mjs'), 'lease', ...args], { encoding: 'utf8', cwd: S, env: env({ DESK_LEASE_DIR: dir }) });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
// desk-env preview-slot: the preview-build slot for §4 Vercel's team, taken before a push.
{
  const conf = (vercel) => { const c = join(S, `conf-${n++}.md`); writeFileSync(c, `## 4. Tracker, tools and team\n| Field | Value |\n|---|---|\n| Vercel | ${vercel} |\n`); return c; };
  const slot = (dir, config, args) => {
    const r = spawnSync(process.execPath, [join(root, 'desk/bin/desk-env-cli.mjs'), 'preview-slot', ...args], { encoding: 'utf8', cwd: S, env: env({ DESK_LEASE_DIR: dir, DESK_CONFIG: config }) });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  const d = fresh(); const team = conf('`acme` `web: prj_1`');
  const first = slot(d, team, ['K-1', 'push']);
  t('a push takes the preview slot for the §4 Vercel team, with no owner, for 1200 seconds', [first.code, JSON.parse(readFileSync(join(d, 'leases.json'), 'utf8')).leases.map((l) => [l.kind, l.key, l.owner, l.label, l.ttl])], [0, [['preview-build', 'acme', null, 'K-1 push', 1200]]]);
  const same = slot(d, team, ['--wait', '0', 'K-1', 'push']);
  t('DS-912: the same label again renews that unit rather than waiting', [same.code, same.out === first.out, /^renewed /.test(same.err)], [0, true, true]);
  t('a second push while that build runs is refused when it will not wait', slot(d, team, ['--wait', '0', 'K-2']).code, 3);
  t('with §4 Vercel none there is nothing to take', [slot(fresh(), conf('`none`'), ['K-3']).code, slot(fresh(), conf('`none`'), ['K-3']).out], [0, 'no preview slot to take: §4 Vercel names no team']);
  t('a --wait that is not a whole number is a usage error', slot(fresh(), team, ['--wait', 'soon', 'K-4']).code, 2);
  const r = fresh(); const id = slot(r, team, ['K-5']).out;
  const label = () => JSON.parse(readFileSync(join(r, 'leases.json'), 'utf8')).leases[0].label;
  deskEnv(r, ['renew', id, 'preview-build', 'acme', '--ttl', '600', '--no-owner']);
  const kept = label();
  deskEnv(r, ['renew', id, 'preview-build', 'acme', '--ttl', '600', '--no-owner', '--label', 'the build of K-5']);
  t('a renew keeps its label unless it names one, which it then takes', [kept, label()], ['K-5', 'the build of K-5']);
}

const nodeAsync = (args, extra) => new Promise((resolve) => {
  const c = spawn(process.execPath, args, { env: env(extra) });
  let out = ''; let err = '';
  c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
  c.on('close', (code) => resolve({ code, out: out.trim(), err: err.trim() }));
});
const cliAsync = (dir, args) => nodeAsync([join(root, 'desk/bin/leases.mjs'), ...args], { DESK_LEASE_DIR: dir });
// A live owner process, killed at the end.
const owners = [];
const owner = () => { const c = spawn('sleep', ['300'], { stdio: 'ignore' }); owners.push(c); return c; };
const exited = (c) => new Promise((resolve) => { if (c.exitCode !== null || c.signalCode !== null) resolve(); else c.once('exit', resolve); });
const log = (dir) => (existsSync(join(dir, 'leases.log.jsonl')) ? readFileSync(join(dir, 'leases.log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const store = (dir) => JSON.parse(readFileSync(join(dir, 'leases.json'), 'utf8'));
const json = (dir) => cli(dir, ['list', '--json']).out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // AC1: a port lease is granted, and listed with its owner, TTL and expiry.
  {
    const d = fresh(); const a = owner();
    const r = deskEnv(d, ['acquire', 'port', '4101', '--ttl', '900', '--label', 'pass DS-1', '--pid', String(a.pid)]);
    t('AC1: acquire exits 0', r.code, 0);
    t('AC1: it prints a lease id', /^L-[0-9a-f]{10}$/.test(r.out), true);
    const [l] = json(d);
    t('AC1: the list shows the lease, its owner and TTL', `${l?.id === r.out} ${l?.kind} ${l?.key} ${l?.owner?.pid === a.pid} ${l?.ttl}`, 'true port 4101 true 900');
    t('AC1: it expires its TTL after it was acquired', Date.parse(l.expires) - Date.parse(l.acquired), 900_000);
    const plain = deskEnv(d, ['list']).out.split('\n');
    t('AC1: the plain list shows it too', plain[1], listRow(l));
    t('AC1: the plain list names the owner, TTL and expiry', plain[1].includes(`pid ${a.pid}`) && plain[1].includes('900s') && plain[1].includes(l.expires), true);
    t('AC1: the grant is logged with the store lock hold time', log(d).map((e) => `${e.event} ${e.id === r.out} ${Number.isInteger(e.hold_ms)}`), ['grant true true']);
  }

  // AC2: a second owner without waiting is refused, naming the holder.
  {
    const d = fresh(); const a = owner(); const b = owner();
    cli(d, ['acquire', 'port', '4101', '--ttl', '900', '--label', 'pass DS-1', '--pid', String(a.pid)]);
    const r = cli(d, ['acquire', 'port', '4101', '--ttl', '900', '--label', 'worker DS-2', '--pid', String(b.pid)]);
    t('AC2: exits 3', r.code, 3);
    t('AC2: names the holder\'s label and pid', r.err.includes('port 4101 is held by pass DS-1') && r.err.includes(`pid ${a.pid}`), true);
    t('AC2: the log records a refuse', log(d).map((e) => e.event), ['grant', 'refuse']);
    t('AC2: nothing was granted', json(d).length, 1);
  }

  // AC3: a waiter gets the lease once the holder releases it within the wait.
  {
    const d = fresh(); const a = owner(); const b = owner();
    const id = cli(d, ['acquire', 'port', '4101', '--ttl', '900', '--pid', String(a.pid)]).out;
    const waiting = cliAsync(d, ['acquire', 'port', '4101', '--ttl', '900', '--wait', '10', '--label', 'waiter', '--pid', String(b.pid)]);
    await sleep(1000);
    const rel = cli(d, ['release', id, '--pid', String(a.pid)]);
    const r = await waiting;
    t('AC3: the release exits 0', rel.code, 0);
    t('AC3: the waiter is granted and exits 0', `${r.code} ${/^L-/.test(r.out)}`, '0 true');
    t('AC3: the waiter holds it now', json(d).map((l) => `${l.label} ${l.owner.pid === b.pid}`), ['waiter true']);
  }

  // AC4: a waiter whose wait runs out exits 75 holding nothing.
  {
    const d = fresh(); const a = owner(); const b = owner();
    cli(d, ['acquire', 'port', '4101', '--ttl', '900', '--label', 'holder', '--pid', String(a.pid)]);
    const t0 = Date.now();
    const r = cli(d, ['acquire', 'port', '4101', '--ttl', '900', '--wait', '4', '--pid', String(b.pid)]);
    t('AC4: exits 75', r.code, 75);
    t('AC4: after the 4 seconds', Date.now() - t0 >= 4000, true);
    t('AC4: says what it waits for first', r.err.split('\n')[0].startsWith('desk-env lease: waiting for port 4101: port 4101 is held by holder'), true);
    t('AC4: says it gave up, naming the holder', r.err.split('\n').at(-1).startsWith('gave up after 4s waiting: port 4101 is held by holder'), true);
    t('AC4: it holds nothing', json(d).map((l) => l.owner.pid === b.pid), [false]);
    t('AC4: the log records it gave up', log(d).map((e) => e.event), ['grant', 'gave-up']);
  }

  // AC5: the counted heavy pool refuses a fourth slot while three are held.
  {
    const d = fresh(); const o = [owner(), owner(), owner(), owner()];
    const slots = { DESK_TEST_LOCK_SLOTS: '3' };
    const got = ['test', 'tsc', 'lint'].map((k, i) => cli(d, ['acquire', 'slot', k, '--ttl', '600', '--label', `${k} run`, '--pid', String(o[i].pid)], slots).code);
    t('AC5: test, tsc and lint each take a heavy slot', got, [0, 0, 0]);
    const r = cli(d, ['acquire', 'slot', 'test', '--ttl', '600', '--pid', String(o[3].pid)], slots);
    t('AC5: a fourth exits 3', r.code, 3);
    t('AC5: the message says all 3 heavy slots are held', r.err.includes('all 3 heavy slots are held'), true);
    t('AC5: the browser slot is its own pool', cli(d, ['acquire', 'slot', 'browser', '--ttl', '600', '--pid', String(o[3].pid)], slots).code, 0);
  }

  // AC6: a lease whose owner has exited lapses at the next command.
  {
    const d = fresh(); const a = owner();
    cli(d, ['acquire', 'port', '4102', '--ttl', '900', '--label', 'gone soon', '--pid', String(a.pid)]);
    a.kill(); await exited(a);
    t('AC6: the lease is gone from the list', json(d), []);
    const lapse = log(d).find((e) => e.event === 'lapse');
    t('AC6: the log has a lapse naming the owner and "owner exited"', `${lapse?.owner?.pid === a.pid} ${lapse?.label} ${lapse?.why}`, 'true gone soon owner exited');
    t('AC6: the port is free again', cli(d, ['acquire', 'port', '4102', '--ttl', '60', '--pid', String(owner().pid)]).code, 0);
  }

  // AC7: a lease whose pid now belongs to a later process lapses as if its owner exited.
  {
    const d = fresh(); const a = owner();
    cli(d, ['acquire', 'port', '4103', '--ttl', '900', '--label', 'old owner', '--pid', String(a.pid)]);
    const s = store(d); s.leases[0].owner.start = 'a process that started earlier';
    writeFileSync(join(d, 'leases.json'), JSON.stringify(s));
    t('AC7: the lease has lapsed', json(d), []);
    const lapse = log(d).find((e) => e.event === 'lapse');
    t('AC7: logged as its owner exited, naming the pid', `${lapse?.why} ${lapse?.owner?.pid === a.pid} ${String(lapse?.detail).startsWith(`pid ${a.pid} now belongs to a process started`)}`, 'owner exited true true');
  }

  // AC8: the owner releases by id and the key is free at once.
  {
    const d = fresh(); const a = owner(); const b = owner();
    const id = cli(d, ['acquire', 'merge', 'acme/widgets@main', '--ttl', '900', '--pid', String(a.pid)]).out;
    const other = cli(d, ['release', id, '--pid', String(b.pid)]);
    t('another process may not release it', `${other.code} ${other.err.includes('only its owner releases it')}`, '3 true');
    const r = cli(d, ['release', id, '--pid', String(a.pid)]);
    t('AC8: release exits 0', r.code, 0);
    t('AC8: the key is free at once', cli(d, ['acquire', 'merge', 'acme/widgets@main', '--ttl', '900', '--pid', String(b.pid)]).code, 0);
    t('AC8: the log records the release', log(d).map((e) => `${e.event}${e.event === 'release' ? ` ${e.id === id}` : ''}`), ['grant', 'release true', 'grant']);
  }

  // AC9: releasing an id the store does not hold changes nothing.
  {
    const d = fresh(); const a = owner();
    cli(d, ['acquire', 'port', '4104', '--ttl', '900', '--pid', String(a.pid)]);
    const before = `${readFileSync(join(d, 'leases.json'), 'utf8')}|${readFileSync(join(d, 'leases.log.jsonl'), 'utf8')}`;
    const r = cli(d, ['release', 'L-0000000000', '--pid', String(a.pid)]);
    t('AC9: exits 0, saying the lease was already gone', `${r.code} ${r.out}`, '0 lease L-0000000000 was already gone');
    t('AC9: the store and the log are unchanged', `${readFileSync(join(d, 'leases.json'), 'utf8')}|${readFileSync(join(d, 'leases.log.jsonl'), 'utf8')}` === before, true);
  }

  // AC10: the JSON list prints one object per lease, and the plain list the same rows.
  {
    const d = fresh(); const a = owner();
    cli(d, ['acquire', 'port', '4105', '--ttl', '900', '--label', 'dev server', '--pid', String(a.pid)]);
    cli(d, ['acquire', 'slot', 'browser', '--ttl', '300', '--label', 'capture', '--pid', String(a.pid)]);
    const lines = cli(d, ['list', '--json']).out.split('\n');
    const objs = lines.map((l) => JSON.parse(l));
    t('AC10: one JSON object per lease', objs.map((o) => `${o.kind} ${o.key}`), ['port 4105', 'slot browser']);
    t('AC10: each has its id, kind, key, units, owner, label, acquired time and expiry',
      objs.every((o) => ['id', 'kind', 'key', 'units', 'owner', 'label', 'acquired', 'expires'].every((k) => o[k] != null)), true);
    const plain = cli(d, ['list']).out.split('\n');
    t('AC10: the plain list shows the same rows', plain.slice(1), objs.map(listRow));
  }

  // AC11: an unknown kind or a missing TTL is a usage error that takes nothing.
  {
    const d = fresh(); const a = owner();
    const k = cli(d, ['acquire', 'socket', '4101', '--ttl', '900', '--pid', String(a.pid)]);
    t('AC11: an unknown kind exits 2, named', `${k.code} ${k.err.split('\n')[0]}`, '2 desk-env lease: unknown lease kind "socket": want one of port, slot, preview-build, merge, mem, prod');
    const ttl = cli(d, ['acquire', 'port', '4101', '--pid', String(a.pid)]);
    t('AC11: no TTL exits 2, named', `${ttl.code} ${ttl.err.split('\n')[0]}`, '2 desk-env lease: acquire needs --ttl <seconds>');
    t('AC11: nothing was taken', existsSync(join(d, 'leases.json')), false);
  }

  // AC12: a store lock left by a holder that died over 10 seconds ago is cleared.
  {
    const d = fresh(); mkdirSync(d, { recursive: true });
    const lockDir = join(d, 'leases.json.lock');
    const old = new Date(Date.now() - 11_000);
    const dead = spawnSync('true').pid;
    mkdirSync(lockDir); writeFileSync(join(lockDir, 'pid'), `${dead}\n`); utimesSync(lockDir, old, old);
    const r = cli(d, ['list']);
    t('AC12: a dead holder\'s lock is cleared and the command completes', `${r.code} ${r.out}`, '0 no leases');
    // A pid since reused by a live process does not keep it either.
    const a = owner();
    mkdirSync(lockDir); writeFileSync(join(lockDir, 'pid'), `${a.pid}\n`); utimesSync(lockDir, old, old);
    const t0 = Date.now();
    const r2 = cli(d, ['acquire', 'port', '4106', '--ttl', '60', '--pid', String(a.pid)]);
    t('AC12: an old lock whose pid is alive is cleared at once', `${r2.code} ${Date.now() - t0 < 5000}`, '0 true');
    t('AC12: the lock is let go after', existsSync(lockDir), false);
  }

  // A live owner's lease survives a command run under another TZ (macOS reads start times with ps,
  // which prints local time).
  {
    const d = fresh(); const a = owner();
    cli(d, ['acquire', 'port', '4107', '--ttl', '60', '--pid', String(a.pid)], { TZ: 'Asia/Tokyo' });
    const r = cli(d, ['list', '--json'], { TZ: 'America/New_York' });
    t('a lease taken under one TZ is still live under another', r.out.split('\n').filter(Boolean).length, 1);
  }

  // The heavy pool is sized as the test lock sizes it: a DESK_TEST_LOCK_SLOTS that is not a whole
  // number is 1 slot, not the profile's.
  {
    const d = fresh(); const a = owner(); const b = owner();
    const machine = join(S, 'machine-slots.md');
    writeFileSync(machine, `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| \`test-lock-slots\` | \`3\` | test |\n| \`lease-kinds\` | \`${ALL_ON}\` | test |\n`);
    const bogus = { DESK_MACHINE: machine, DESK_TEST_LOCK_SLOTS: 'many' };
    cli(d, ['acquire', 'slot', 'test', '--ttl', '60', '--pid', String(a.pid)], bogus);
    const r = cli(d, ['acquire', 'slot', 'tsc', '--ttl', '60', '--pid', String(b.pid)], bogus);
    t('a bad DESK_TEST_LOCK_SLOTS is one heavy slot', `${r.code} ${r.err.startsWith('refused: the heavy slot is held by')}`, '3 true');
    t('without it the profile sizes the pool', cli(d, ['acquire', 'slot', 'tsc', '--ttl', '60', '--pid', String(b.pid)], { DESK_MACHINE: machine }).code, 0);
  }

  // preview-build-slots is set with desk-env machine set, and sizes each Vercel team's pool.
  {
    const d = fresh(); const o = [owner(), owner(), owner()];
    const machine = join(S, 'machine-preview.md');
    const set = spawnSync(process.execPath, [join(root, 'desk/bin/desk-env-cli.mjs'), 'machine', 'set', 'preview-build-slots=2', `lease-kinds=${ALL_ON}`], { encoding: 'utf8', cwd: S, env: env({ DESK_MACHINE: machine }) });
    t('machine set writes preview-build-slots', set.status, 0);
    const got = o.map((c) => cli(d, ['acquire', 'preview-build', 'acme', '--ttl', '600', '--pid', String(c.pid)], { DESK_MACHINE: machine }));
    t('two preview builds for a team, then refused', got.map((r) => r.code), [0, 0, 3]);
    t('the refusal names the pool', got[2].err.includes('all 2 preview-build slots for acme are held'), true);
  }

  // An unreadable store is exit 4 and left as it is.
  {
    const d = fresh(); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'leases.json'), '{ not json');
    const r = cli(d, ['list']);
    t('an unreadable store exits 4, named', `${r.code} ${r.err.includes('is unreadable')}`, '4 true');
    t('and is left as it is', readFileSync(join(d, 'leases.json'), 'utf8'), '{ not json');
  }

  // ---- shadow and off kinds, grace before a hard lapse, renew, Claude-session owners,
  // force-release and reset.
  // Makes lease `id` look taken (or last renewed) `s` seconds ago, its expiry its TTL after that.
  const age = (d, id, s) => {
    const st = store(d); const l = st.leases.find((x) => x.id === id);
    const at = Date.now() - s * 1000;
    l.acquired = new Date(at).toISOString(); l.expires = new Date(at + l.ttl * 1000).toISOString();
    writeFileSync(join(d, 'leases.json'), JSON.stringify(st));
  };
  const SHADOW_PORT = machineWith({ 'lease-kinds': 'port=shadow' });

  // DS-919 AC1: with no lease-kinds row, every kind is on.
  {
    const d = fresh();
    const r = cli(d, ['mode'], { DESK_MACHINE: NO_MACHINE });
    t('DS-919 AC1: with no lease-kinds row every kind reads as on', r.out.split('\n'), ['port\ton', 'slot\ton', 'preview-build\ton', 'merge\ton', 'mem\ton']);
    t('DS-919 AC1: and nothing is named wrong', r.err, '');
    t('DS-919 AC1: one kind asked alone', cli(d, ['mode', 'merge'], { DESK_MACHINE: NO_MACHINE }).out, 'on');
    t('DS-919 AC1: and in-process, for every kind', ['port', 'slot', 'preview-build', 'merge', 'mem'].map((k) => kindMode(k, { machineValue: () => null }).mode), ['on', 'on', 'on', 'on', 'on']);
    const a = owner(); const b = owner();
    cli(d, ['acquire', 'port', '4130', '--ttl', '900', '--pid', String(a.pid)], { DESK_MACHINE: NO_MACHINE });
    t('DS-919 AC1: so a second holder is refused', cli(d, ['acquire', 'port', '4130', '--ttl', '900', '--pid', String(b.pid)], { DESK_MACHINE: NO_MACHINE }).code, 3);
  }

  // DS-919 AC2: a row setting merge to shadow leaves merge in shadow and every other kind on.
  {
    const d = fresh();
    const r = cli(d, ['mode'], { DESK_MACHINE: machineWith({ 'lease-kinds': 'merge=shadow' }) });
    t('DS-919 AC2: merge reads as shadow, every other kind as on', r.out.split('\n'), ['port\ton', 'slot\ton', 'preview-build\ton', 'merge\tshadow', 'mem\ton']);
    t('DS-919 AC2: and the merge driver\'s own read of it', kindMode('merge', { machineValue: () => 'merge=shadow' }).mode, 'shadow');
  }

  // DS-919 AC5: while the slot kind is on only by default, a lock wrapper of an older release waiting
  // on the lock files (its waiting marker carries no .lease tag) keeps it in shadow, named with its pid.
  {
    const locks = join(S, `locks-${n++}`); const wdir = join(locks, 'desk-test.waiting');
    mkdirSync(wdir, { recursive: true });
    const old = owner(); const mine = owner();
    writeFileSync(join(wdir, String(old.pid)), '');
    writeFileSync(join(wdir, `${mine.pid}.lease`), ''); writeFileSync(join(wdir, String(mine.pid)), '');
    const envOf = (raw) => ({ machineValue: () => raw, lockDir: () => locks });
    const releaseOf = (pid) => (pid === old.pid ? 'a1b2c3d' : null);
    const older = olderWaiters({ dir: locks, releaseOf });
    t('DS-919 AC5: the untagged waiter is named with its release and pid, the tagged one is not', older, [{ pid: old.pid, release: 'a1b2c3d' }]);
    // A run of this release granted while the markers are read takes its marker out, then its tag.
    const leaving = owner();
    writeFileSync(join(wdir, `${leaving.pid}.lease`), ''); writeFileSync(join(wdir, String(leaving.pid)), '');
    const granting = (pid) => {
      if (pid === leaving.pid) for (const f of [String(pid), `${pid}.lease`]) rmSync(join(wdir, f), { force: true });
      return true;
    };
    t('DS-919 AC5: a run of this release leaving the queue as it is read is never named older', olderWaiters({ dir: locks, isAlive: granting, releaseOf }).map((w) => w.pid), [old.pid]);
    leaving.kill(); await exited(leaving);
    const m = kindMode('slot', envOf(null), { waiters: older });
    t('DS-919 AC5: the slot kind stays in shadow while it waits', m.mode, 'shadow');
    t('DS-919 AC5: and the problem names that release and its pid', m.problem, `\`lease-kinds\` leaves slot on by default, but a lock wrapper waits on the lock files alone (release a1b2c3d, pid ${old.pid}): slot stays in shadow until it is gone`);
    t('DS-919 AC5: the profile check says the same', profileProblems({ sizing: {} }, { olderWaiters: older }), [m.problem]);
    t('DS-919 AC5: read from the lock directory in-process too', kindMode('slot', envOf('port=on')).mode, 'shadow');
    t('DS-919 AC5: every other kind stays on', kindMode('port', envOf(null)).mode, 'on');
    t('DS-919 AC5: a row that sets slot on itself is not overridden', kindMode('slot', envOf('slot=on')).mode, 'on');
    t('DS-919 AC5: nor is the profile check', profileProblems({ sizing: { 'lease-kinds': { value: 'slot=on' } } }, { olderWaiters: older }), []);
    const r = cli(fresh(), ['mode', 'slot'], { DESK_MACHINE: NO_MACHINE, DESK_LOCK_DIR: locks });
    t('DS-919 AC5: desk-env lease mode slot reads shadow and says why', `${r.out} | ${r.err.includes(`pid ${old.pid}`)}`, 'shadow | true');
    old.kill(); await exited(old);
    t('DS-919 AC5: once it has gone the slot kind is on', kindMode('slot', envOf(null)).mode, 'on');
    t('DS-919 AC5: and its marker is cleared', readdirSync(wdir).sort(), [String(mine.pid), `${mine.pid}.lease`].sort());
    mine.kill(); await exited(mine);
    olderWaiters({ dir: locks });
    t('DS-919 AC5: a tag whose waiter exited is cleared with its marker', readdirSync(wdir), []);
  }

  // AC2: in shadow a second holder is granted, and the log records the would-refuse naming both.
  {
    const d = fresh(); const a = owner(); const b = owner();
    const first = cli(d, ['acquire', 'port', '4101', '--ttl', '900', '--label', 'pass DS-1', '--pid', String(a.pid)], { DESK_MACHINE: SHADOW_PORT });
    const r = cli(d, ['acquire', 'port', '4101', '--ttl', '900', '--label', 'worker DS-2', '--pid', String(b.pid)], { DESK_MACHINE: SHADOW_PORT });
    t('DS-908 AC2: granted, exit 0, printing its id', `${r.code} ${/^L-[0-9a-f]{10}$/.test(r.out)}`, '0 true');
    t('DS-908 AC2: it says what on would have refused', r.err.startsWith('shadow: granted, but on would refuse: port 4101 is held by pass DS-1'), true);
    const w = log(d).find((e) => e.event === 'would-refuse');
    t('DS-908 AC2: the log records a would-refuse before the grant', log(d).map((e) => e.event), ['grant', 'would-refuse', 'grant']);
    t('DS-908 AC2: naming the holder and the new owner', `${w?.holders?.map((h) => `${h.label} ${h.owner.pid === a.pid} ${h.id === first.out}`)} | ${w?.label} ${w?.owner?.pid === b.pid}`, 'pass DS-1 true true | worker DS-2 true');
    t('DS-908 AC2: both leases are listed', json(d).length, 2);
  }

  // AC3: with the kind off, an acquire takes nothing and says so.
  {
    const d = fresh(); const a = owner();
    const r = cli(d, ['acquire', 'port', '4102', '--ttl', '900', '--pid', String(a.pid)], { DESK_MACHINE: machineWith({ 'lease-kinds': 'port=off slot=on' }) });
    t('DS-908 AC3: exits 0 printing no lease id', `${r.code} [${r.out}]`, '0 []');
    t('DS-908 AC3: says the kind is off', r.err, 'the port lease kind is off: nothing taken');
    t('DS-908 AC3: took nothing and logged nothing', `${existsSync(join(d, 'leases.json'))} ${existsSync(join(d, 'leases.log.jsonl'))}`, 'false false');
    t('DS-908 AC3: a bad key is still a usage error', cli(d, ['acquire', 'port', 'x', '--ttl', '900'], { DESK_MACHINE: machineWith({ 'lease-kinds': 'port=off' }) }).code, 2);
    const memOff = machineWith({ 'lease-kinds': 'mem=off' });
    const m = cli(d, ['acquire', 'mem', 'suite', '--ttl', '900', '--units', '4', '--pid', String(a.pid)], { DESK_MACHINE: memOff });
    t('an off mem kind takes nothing without a memory ceiling', `${m.code} ${m.err}`, '0 the mem lease kind is off: nothing taken');
    t('and renews nothing without one', cli(d, ['renew', 'L-00000000cc', 'mem', 'suite', '--ttl', '900', '--pid', String(a.pid)], { DESK_MACHINE: memOff }).code, 0);
  }

  // AC4: a live owner that has not renewed keeps its lease through its grace (1350s of a 900s TTL).
  {
    const d = fresh(); const a = owner(); const b = owner();
    const id = cli(d, ['acquire', 'port', '4103', '--ttl', '900', '--label', 'sleeper', '--pid', String(a.pid)]).out;
    age(d, id, 1350);
    const r = cli(d, ['acquire', 'port', '4103', '--ttl', '900', '--pid', String(b.pid)]);
    t('DS-908 AC4: refused inside the grace', `${r.code} ${r.err.startsWith('refused: port 4103 is held by sleeper')}`, '3 true');
  }

  // AC5: past twice its TTL (1801s of 900s) the lease hard-lapses, and the next acquire is granted.
  {
    const d = fresh(); const a = owner(); const b = owner();
    const id = cli(d, ['acquire', 'port', '4104', '--ttl', '900', '--label', 'hung', '--pid', String(a.pid)]).out;
    age(d, id, 1801);
    const r = cli(d, ['acquire', 'port', '4104', '--ttl', '900', '--pid', String(b.pid)]);
    t('DS-908 AC5: granted', r.code, 0);
    const lapse = log(d).find((e) => e.event === 'lapse');
    t('DS-908 AC5: the log records a hard lapse naming the owner', `${lapse?.id === id} ${lapse?.owner?.pid === a.pid} ${lapse?.label} ${lapse?.why}`, 'true true hung hard lapse');
  }

  // AC6: a slot whose owner still runs is never hard-lapsed (4000s of an 1800s TTL).
  {
    const d = fresh(); const a = owner(); const b = owner();
    const id = cli(d, ['acquire', 'slot', 'test', '--ttl', '1800', '--label', 'full suite', '--pid', String(a.pid)]).out;
    age(d, id, 4000);
    const r = cli(d, ['acquire', 'slot', 'test', '--ttl', '1800', '--pid', String(b.pid)]);
    t('DS-908 AC6: refused', `${r.code} ${r.err.startsWith('refused: the heavy slot is held by full suite')}`, '3 true');
    t('DS-908 AC6: the lease stays live', json(d).map((l) => `${l.id === id} ${l.owner.pid === a.pid}`), ['true true']);
    t('DS-908 AC6: nothing lapsed', log(d).some((e) => e.event === 'lapse'), false);
  }

  // AC7: a renew hands the lease to a new owner with a fresh expiry, and the old owner's exit no
  // longer lapses it.
  {
    const d = fresh(); const a = owner(); const b = owner();
    const id = cli(d, ['acquire', 'port', '4105', '--ttl', '900', '--label', 'handed', '--pid', String(a.pid)]).out;
    age(d, id, 800);
    const r = cli(d, ['renew', id, 'port', '4105', '--ttl', '900', '--pid', String(b.pid)]);
    t('DS-908 AC7: the renew exits 0', `${r.code} ${r.out.startsWith(`renewed port 4105 (lease ${id}) until`)}`, '0 true');
    const [l] = json(d);
    t('DS-908 AC7: the list shows the new owner', `${l?.id === id} ${l?.owner?.pid === b.pid}`, 'true true');
    t('DS-908 AC7: and a fresh expiry', Date.parse(l.expires) - Date.now() > 890_000, true);
    const renewed = log(d).find((e) => e.event === 'renew');
    t('DS-908 AC7: the log records the renew and the owner it had', `${renewed?.owner?.pid === b.pid} ${renewed?.was?.pid === a.pid}`, 'true true');
    a.kill(); await exited(a);
    t('DS-908 AC7: the old owner exiting does not lapse it', json(d).map((x) => x.id === id), [true]);
  }

  // AC8: renewing a lease the store has lost re-creates it, under the same id, where its key is free.
  {
    const d = fresh(); const a = owner();
    const r = cli(d, ['renew', 'L-00000000aa', 'port', '4106', '--ttl', '900', '--label', 'woke up', '--pid', String(a.pid)]);
    t('DS-908 AC8: exits 0, saying it was re-created', `${r.code} ${r.out.startsWith('re-created port 4106 (lease L-00000000aa), which the store no longer held')}`, '0 true');
    t('DS-908 AC8: the lease is back for that owner', json(d).map((l) => `${l.id} ${l.owner.pid === a.pid} ${l.label}`), ['L-00000000aa true woke up']);
    t('DS-908 AC8: the log says it was re-created', log(d).map((e) => `${e.event} ${e.id}`), ['re-create L-00000000aa']);
  }

  // AC9: renewing a lost lease whose key another owner now holds exits 3, naming that holder.
  {
    const d = fresh(); const a = owner(); const c = owner();
    cli(d, ['acquire', 'port', '4107', '--ttl', '900', '--label', 'newcomer', '--pid', String(c.pid)]);
    const r = cli(d, ['renew', 'L-00000000bb', 'port', '4107', '--ttl', '900', '--pid', String(a.pid)]);
    t('DS-908 AC9: exits 3', r.code, 3);
    t('DS-908 AC9: names the other holder', r.err.includes('port 4107 is held by newcomer') && r.err.includes(`pid ${c.pid}`), true);
    t('DS-908 AC9: nothing was re-created', json(d).map((l) => l.owner.pid === c.pid), [true]);
    t('a renew names the lease\'s own kind and key', cli(d, ['renew', json(d)[0].id, 'port', '4108', '--ttl', '900', '--pid', String(c.pid)]).code, 2);
  }

  // AC10: a lease owned by the Claude session outlives the shell command that took it. A symlink named
  // claude to node stands in for the claude binary; it runs the acquire through sh and stays up. The
  // shell has work after the acquire, so it forks rather than execs it: the session is two hops up,
  // and neither the caller's parent nor the default owner is the session.
  {
    const d = fresh();
    const bin = join(S, 'bin'); mkdirSync(bin, { recursive: true });
    const claude = join(bin, 'claude');
    if (!existsSync(claude)) symlinkSync(process.execPath, claude);
    const cmd = `"${process.execPath}" "${join(root, 'desk/bin/leases.mjs')}" acquire port 4109 --ttl 900 --label session --owner claude; s=$?; exit $s`;
    const code = `const r = require('child_process').spawnSync('/bin/sh', ['-c', ${JSON.stringify(cmd)}], { encoding: 'utf8' }); console.log(JSON.stringify({ code: r.status, out: r.stdout.trim(), err: r.stderr.trim() })); setInterval(() => {}, 1000);`;
    const session = spawn(claude, ['-e', code], { env: env({ DESK_LEASE_DIR: d }), stdio: ['ignore', 'pipe', 'ignore'] });
    owners.push(session);
    const said = await new Promise((resolve) => { let buf = ''; session.stdout.on('data', (x) => { buf += x; if (buf.includes('\n')) resolve(JSON.parse(buf)); }); });
    t('DS-908 AC10: the acquire exits 0', `${said.code} ${/^L-/.test(said.out)}`, '0 true');
    t('DS-908 AC10: the lease is owned by the Claude session, after the shell command exited', json(d).map((l) => `${l.id === said.out} ${l.owner.pid === session.pid}`), ['true true']);
    session.kill(); await exited(session);
    t('DS-908 AC10: it lapses once the session exits', json(d), []);
  }

  // AC11: with no Claude Code process above the caller, --owner claude refuses. The process tree is a
  // fixture, since this suite may itself run under Claude Code.
  {
    const d = fresh(); const lines = [];
    const tree = [{ pid: process.pid, ppid: 900, args: 'node leases.mjs' }, { pid: 900, ppid: 901, args: '/bin/zsh -l' }, { pid: 901, ppid: 1, args: '/usr/sbin/sshd' }];
    const fakeEnv = { machineValue: (k) => (k === 'lease-kinds' ? ALL_ON : null), testLockSlots: () => 1, psRows: () => tree };
    const code = leaseCli(['acquire', 'port', '4110', '--ttl', '900', '--owner', 'claude'], { env: fakeEnv, dir: d, out: (s) => lines.push(s), err: (s) => lines.push(s) });
    t('DS-908 AC11: exits 2', code, 2);
    t('DS-908 AC11: says no Claude session was found above the caller', lines[0], 'desk-env lease: --owner claude: no Claude session was found above the caller');
    t('DS-908 AC11: nothing was taken', existsSync(join(d, 'leases.json')), false);
    const npm = [{ pid: 10, ppid: 11, args: 'sh -c x' }, { pid: 11, ppid: 12, args: 'node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume' }, { pid: 12, ppid: 1, args: '/opt/homebrew/bin/claude' }];
    t('the nearest Claude Code ancestor is found, an npm install run under node included', claudeAncestor(npm, 10), 11);
    const deep = [{ pid: 20, ppid: 21, args: 'node leases.mjs' }, { pid: 21, ppid: 22, args: '/bin/sh -c x' }, { pid: 22, ppid: 23, args: 'npm run test' }, { pid: 23, ppid: 1, args: '/Users/me/.local/bin/claude --resume' }];
    t('a Claude session behind several other processes is found', claudeAncestor(deep, 20), 23);
    const linked = [{ pid: 30, ppid: 31, args: 'sh -c x' }, { pid: 31, ppid: 1, args: 'node /opt/homebrew/bin/claude' }];
    t('an npm install run through its claude link on the PATH is found', claudeAncestor(linked, 30), 31);
    const spaced = [{ pid: 50, ppid: 51, args: 'sh -c x' }, { pid: 51, ppid: 52, args: 'node /opt/Desk Tools/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume' }, { pid: 52, ppid: 53, args: 'sh -c y' }, { pid: 53, ppid: 1, args: 'node --max-old-space-size=4096 /opt/Desk Tools/bin/claude' }];
    t('an npm install under a prefix holding a space is found, by its entry point', claudeAncestor(spaced, 50), 51);
    t('and by its claude link', claudeAncestor(spaced, 52), 53);
    t('node running some other script is not a session', claudeAncestor([{ pid: 60, ppid: 61, args: 'x' }, { pid: 61, ppid: 1, args: 'node /usr/lib/node_modules/npm/bin/npm-cli.js run claude-docs' }], 60), null);
    const shell = [{ pid: 40, ppid: 41, args: 'node leases.mjs' }, { pid: 41, ppid: 1, args: 'sh -c /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js --version' }];
    t('a shell that only names the Claude Code entry point is not a session', claudeAncestor(shell, 40), null);
    t('a process is not its own Claude session', claudeAncestor([{ pid: 5, ppid: 1, args: 'claude' }], 5), null);
  }

  // AC12: a preview build with no owner lapses when its TTL passes, at the next lease command.
  {
    const d = fresh();
    const id = cli(d, ['acquire', 'preview-build', 'acme', '--ttl', '1200', '--label', 'DS-12 preview', '--no-owner']).out;
    t('DS-908 AC12: an ownerless preview build is granted', json(d).map((l) => `${l.id === id} ${l.owner}`), ['true null']);
    t('DS-908 AC12: only a preview build may have no owner', cli(d, ['acquire', 'port', '4111', '--ttl', '60', '--no-owner']).code, 2);
    age(d, id, 1201);
    t('DS-908 AC12: the next command lapses it', json(d), []);
    const lapse = log(d).find((e) => e.event === 'lapse');
    t('DS-908 AC12: the log names its label and "TTL passed"', `${lapse?.label} ${lapse?.why}`, 'DS-12 preview TTL passed');
  }

  // AC13: a forced release frees the key, prints the holder, and logs the holder and the reason.
  {
    const d = fresh(); const a = owner(); const b = owner();
    const id = cli(d, ['acquire', 'slot', 'test', '--ttl', '1800', '--label', 'hung suite', '--pid', String(a.pid)]).out;
    const r = cli(d, ['force-release', id, '--reason', 'suite hung for 3 hours']);
    t('DS-908 AC13: exits 0, printing who held it', `${r.code} ${r.out}`, `0 force-released slot test (lease ${id}), held by hung suite (pid ${a.pid}, lease ${id})`);
    t('DS-908 AC13: the key is free', cli(d, ['acquire', 'slot', 'test', '--ttl', '60', '--pid', String(b.pid)]).code, 0);
    const f = log(d).find((e) => e.event === 'force-release');
    t('DS-908 AC13: the log records the forced release, the holder and the reason', `${f?.id === id} ${f?.owner?.pid === a.pid} ${f?.label} | ${f?.reason}`, 'true true hung suite | suite hung for 3 hours');
  }

  // AC14: a forced release without a reason releases nothing.
  {
    const d = fresh(); const a = owner();
    const id = cli(d, ['acquire', 'port', '4112', '--ttl', '900', '--pid', String(a.pid)]).out;
    const r = cli(d, ['force-release', id]);
    t('DS-908 AC14: exits 2, asking for the reason', `${r.code} ${r.err.split('\n')[0]}`, '2 desk-env lease: force-release needs --reason <why>: the log keeps it beside the holder');
    t('DS-908 AC14: a blank reason is no reason', cli(d, ['force-release', id, '--reason', '  ']).code, 2);
    t('DS-908 AC14: the lease is still held', json(d).map((l) => l.id === id), [true]);
  }

  // AC15: an unreadable store refuses an acquire with exit 4, says to fall back, and is kept.
  {
    const d = fresh(); mkdirSync(d, { recursive: true }); const a = owner();
    writeFileSync(join(d, 'leases.json'), '{ not json');
    const r = cli(d, ['acquire', 'port', '4113', '--ttl', '900', '--pid', String(a.pid)]);
    t('DS-908 AC15: exits 4', r.code, 4);
    t('DS-908 AC15: says the store is unreadable and to fall back', r.err.includes('is unreadable') && r.err.includes('fall back to running without the lease'), true);
    t('DS-908 AC15: the file is kept for inspection', readFileSync(join(d, 'leases.json'), 'utf8'), '{ not json');
    t('a forced release needs a readable store too', cli(d, ['force-release', 'L-0000000000', '--reason', 'x']).code, 4);
  }

  // AC16: reset moves the unreadable store aside under a dated name and starts an empty one.
  {
    const d = fresh(); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'leases.json'), '{ not json');
    t('reset needs a reason', cli(d, ['reset']).code, 2);
    const r = cli(d, ['reset', '--reason', 'store truncated by a crash']);
    t('DS-908 AC16: exits 0', r.code, 0);
    const aside = readdirSync(d).filter((f) => /^leases\.json\.unreadable-\d{4}-\d\d-\d\dT[\d-]+Z$/.test(f));
    t('DS-908 AC16: the bad file is moved aside under a dated name', aside.length === 1 && readFileSync(join(d, aside[0]), 'utf8'), '{ not json');
    t('DS-908 AC16: a fresh empty store is written', readFileSync(join(d, 'leases.json'), 'utf8').replace(/\s/g, ''), '{"leases":[]}');
    const reset = log(d).find((e) => e.event === 'reset');
    t('DS-908 AC16: the log records the reset and the reason', `${reset?.reason} ${reset?.moved_to === join(d, aside[0])}`, 'store truncated by a crash true');
    t('a reset of a store that reads is refused', cli(d, ['reset', '--reason', 'again']).code, 3);
  }

  // AC17, and DS-919 AC3: an unknown kind or mode in lease-kinds reads as on, and is named.
  {
    const d = fresh();
    const bad = machineWith({ 'lease-kinds': 'port=shadow sockets=on slot=maybe' });
    const r = cli(d, ['mode'], { DESK_MACHINE: bad });
    t('DS-919 AC3: a kind with an unknown mode reads as on, the known entry as set', r.out.split('\n').slice(0, 2), ['port\tshadow', 'slot\ton']);
    t('DS-919 AC3: a kind set shadow and also to an unknown mode reads as on', kindMode('port', { machineValue: () => 'port=shadow port=maybe' }).mode, 'on');
    t('DS-919 AC3: and so does one set to a mode that is not a word', kindMode('port', { machineValue: () => 'port=off port=off!' }).mode, 'on');
    t('DS-919 AC3: the profile check names the entries and says they read as on', profileProblems({ sizing: { 'lease-kinds': { value: 'port=shadow sockets=on slot=maybe' } } }),
      ['`lease-kinds` names entries it does not know: "sockets=on", "slot=maybe": want <kind>=<mode> entries, kinds port, slot, preview-build, merge, mem and modes off, shadow, on; a kind it names wrongly reads as on']);
    t('DS-908 AC17: the entries it does not know are named, and what they read as', r.err, 'desk-env lease: the machine profile\'s `lease-kinds` names entries it does not know: "sockets=on", "slot=maybe": want <kind>=<mode> entries, kinds port, slot, preview-build, merge, mem and modes off, shadow, on; a kind it names wrongly reads as on');
    const w = spawnSync(process.execPath, [join(root, 'desk/bin/slot-lease.mjs'), 'mode'], { encoding: 'utf8', env: env({ DESK_LEASE_DIR: d, DESK_MACHINE: bad }) });
    t('DS-919 AC3: a lock wrapper\'s start reads the slot mode and names the entries on stderr', `${w.stdout.trim()} | ${w.stderr.trim()}`,
      'on | with-lock.sh: the machine profile\'s `lease-kinds` names entries it does not know: "sockets=on", "slot=maybe": want <kind>=<mode> entries, kinds port, slot, preview-build, merge, mem and modes off, shadow, on; a kind it names wrongly reads as on');
  }

  // ---- DS-912: a PR's preview build takes a unit of its Vercel team's preview-build lease.
  const pb = (d, team, label, extra = [], env2 = {}) => cli(d, ['acquire', 'preview-build', team, '--ttl', '1200', '--no-owner', '--label', label, ...extra], env2);

  // AC4: the unit outlives the command that took it, labelled with the PR, for 1200 seconds.
  {
    const d = fresh();
    const id = pb(d, 'acme', 'acme/web@feat/DS-1-x').out;
    const re = cli(d, ['renew', id, 'preview-build', 'acme', '--ttl', '1200', '--no-owner', '--label', 'acme/web#41']);
    t('DS-912 AC4: renew after opening puts the PR number on the unit', `${re.code} ${json(d).map((l) => `${l.id === id} ${l.label} ${l.owner} ${l.ttl}`)}`, '0 true acme/web#41 null 1200');
    t('DS-912 AC4: after the command exits it is still live, expiring 1200 seconds on', (() => { const [l] = json(d); return Date.parse(l.expires) - Date.parse(l.renewed); })(), 1_200_000);
    const keep = cli(d, ['renew', id, 'preview-build', 'acme', '--ttl', '1200', '--no-owner']);
    t('DS-912: a renew with no --label keeps the label', `${keep.code} ${json(d).map((l) => l.label)}`, '0 acme/web#41');
    age(d, id, 1201);
    t('DS-912 AC4: and lapses once its 1200 seconds pass', json(d), []);
  }

  // A PR's later push or rerun renews its own unit rather than taking a second.
  {
    const d = fresh();
    const id = pb(d, 'acme', 'acme/web#41').out;
    const again = pb(d, 'acme', 'acme/web#41', ['--wait', '2']);
    t('DS-912: the same PR again gets its own unit back at once, saying it renewed it', `${again.code} ${again.out === id} ${again.err}`, `0 true renewed preview-build acme (lease ${id}), which the label acme/web#41 already held`);
    t('DS-912: still one unit held', json(d).length, 1);
    t('DS-912: the log records a renew, not a second grant', log(d).map((e) => e.event), ['grant', 'renew']);
  }

  // AC5, AC10: with every unit held, the next PR on that team waits, saying what it waits for.
  {
    const d = fresh();
    const two = machineWith({ 'lease-kinds': ALL_ON, 'preview-build-slots': '2' });
    const got = ['acme/web#1', 'acme/docs#2', 'acme/web#3'].map((l) => pb(d, 'acme', l, ['--wait', '1'], { DESK_MACHINE: two }));
    t('DS-912 AC5: two units held, the third waits and gives up', got.map((r) => r.code), [0, 0, 75]);
    t('DS-912 AC5: it says it waits on the preview build, naming both holders', got[2].err.split('\n')[0].startsWith('desk-env lease: waiting for the preview-build slot for acme: all 2 preview-build slots for acme are held: acme/web#1 (no owner') && got[2].err.includes('acme/docs#2 (no owner'), true);
    const one = fresh();
    pb(one, 'acme', 'acme/web#5');
    const other = pb(one, 'acme', 'acme/api#6', ['--wait', '1']);
    t('DS-912 AC10: two repos on the same team with one unit: the second waits', `${other.code} ${other.err.includes('the preview-build slot for acme is held by acme/web#5')}`, '75 true');
  }

  // DS-1225 AC2: an ownerless request that has waited past its bound (--front) claims the next free
  // unit, so a PR that takes the slot between its tries cannot starve it.
  {
    const d = fresh();
    const held = pb(d, 'acme', 'acme/web#1').out;
    const front = pb(d, 'acme', 'studia/web@feat/x', ['--front']);
    t('DS-1225 AC2: a --front request is refused while the unit is held', front.code, 3);
    t('DS-1225 AC2: and leaves a claim on the pool', store(d).claims.map((c) => c.label), ['studia/web@feat/x']);
    cli(d, ['release', held]);
    const other = pb(d, 'acme', 'acme/web#2');
    t('DS-1225 AC2: another PR asking first is refused: the claim is ahead of it', `${other.code} ${json(d).length}`, '3 0');
    const own = pb(d, 'acme', 'acme/web#1');
    t('DS-1225 AC2: so is the old holder asking again', own.code, 3);
    const again = pb(d, 'acme', 'studia/web@feat/x', ['--front']);
    t('DS-1225 AC2: the claimant takes the unit on its next try', `${again.code} ${json(d).map((l) => l.label)}`, '0 studia/web@feat/x');
    t('DS-1225 AC2: and its claim is gone', store(d).claims, undefined);
    t('DS-1225 AC2: the log records the claim and its serving', log(d).filter((e) => e.event.startsWith('claim')).map((e) => e.event), ['claim', 'claim-served']);
    t('DS-1225 AC2: --front is for an ownerless request only', cli(d, ['acquire', 'preview-build', 'acme', '--ttl', '60', '--front']).code, 2);
  }
  // A claimant that stops asking frees the pool once its claim's TTL passes.
  {
    const d = fresh();
    const held = pb(d, 'acme', 'acme/web#1').out;
    pb(d, 'acme', 'studia/web@feat/x', ['--front']);
    cli(d, ['release', held]);
    const st = store(d);
    st.claims[0].expires = new Date(Date.now() - 1000).toISOString();
    writeFileSync(join(d, 'leases.json'), JSON.stringify(st));
    t('DS-1225 AC2: a lapsed claim holds nothing back', `${pb(d, 'acme', 'acme/web#2').code} ${store(d).claims}`, '0 undefined');
    t('DS-1225 AC2: and its lapse is logged', log(d).some((e) => e.event === 'claim-lapse'), true);
  }

  // DS-1225 AC3: a base sync refused the slot releases the units of PRs no longer open, rather than
  // counting them as holders; an open PR's, an unread one's and a branch's unit stay.
  {
    const d = fresh();
    for (const l of ['acme/web#1', 'acme/web#2', 'acme/web#3', 'acme/web#4', 'acme/web@feat/y']) pb(d, 'acme', l, [], { DESK_MACHINE: machineWith({ 'lease-kinds': ALL_ON, 'preview-build-slots': '5' }) });
    const was = { ...process.env };
    Object.assign(process.env, { HOME: S, DESK_MACHINE: ON, DESK_CONFIG: join(S, 'none.md'), DESK_LEASE_DIR: d });
    try {
      const { keptStateLookup, reclaimClosedUnits } = await import('../desk/bin/preview-slot.mjs');
      const live = [];
      const look = keptStateLookup((repo, n) => { if (n === '4') throw new Error('unread'); return { 1: 'OPEN', 2: 'MERGED', 3: 'CLOSED' }[n]; }, (repo, n) => { live.push(`${repo}#${n}`); return 'OPEN'; });
      t('DS-1915: a pass takes a unit\'s PR as an earlier pass read it, and reads live only one that closed, before its unit is released',
        [['1', '2', '3', '4'].map((n) => look('globex/site', n)), live], [['OPEN', 'MERGED', 'OPEN', null], ['globex/site#3']]);
      const states = { 1: 'MERGED', 2: 'CLOSED', 3: 'OPEN', 4: null };
      const asked = [];
      const freed = reclaimClosedUnits({ units: json(d), prState: (repo, n) => { asked.push(`${repo}#${n}`); return states[n]; } });
      t('DS-1225 AC3: the merged and the closed PR\'s units are released', `${freed} ${json(d).map((l) => l.label).join(',')}`, '2 acme/web#3,acme/web#4,acme/web@feat/y');
      t('DS-1225 AC3: only PR labels are read, each by its own repo', asked, ['acme/web#1', 'acme/web#2', 'acme/web#3', 'acme/web#4']);
    } finally {
      for (const k of ['HOME', 'DESK_MACHINE', 'DESK_CONFIG', 'DESK_LEASE_DIR']) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; }
    }
  }

  // AC9: repos on different teams never wait on each other.
  {
    const d = fresh();
    t('DS-912 AC9: one unit each for two teams', [pb(d, 'acme', 'acme/web#1'), pb(d, 'globex', 'globex/site#1', ['--wait', '1'])].map((r) => r.code), [0, 0]);
  }

  // AC7, AC8: off takes nothing; shadow grants, logging a would-refuse naming both PRs.
  {
    const d = fresh();
    const off = machineWith({ 'lease-kinds': 'preview-build=off' });
    const r = pb(d, 'acme', 'acme/web#1', ['--wait', '1'], { DESK_MACHINE: off });
    t('DS-912 AC7: off takes nothing and does not wait', `${r.code} ${r.out} ${existsSync(join(d, 'leases.json'))}`, '0  false');
    const sh = machineWith({ 'lease-kinds': 'preview-build=shadow' });
    pb(d, 'acme', 'acme/web#1', [], { DESK_MACHINE: sh });
    const t0 = Date.now();
    const s = pb(d, 'acme', 'acme/web#2', ['--wait', '5'], { DESK_MACHINE: sh });
    t('DS-912 AC8: shadow grants at once', `${s.code} ${Date.now() - t0 < 4000}`, '0 true');
    const w = log(d).find((e) => e.event === 'would-refuse');
    t('DS-912 AC8: the would-refuse names both PRs', `${w?.label} ${w?.holders?.map((h) => h.label)}`, 'acme/web#2 acme/web#1');
  }

  // AC1, AC2, AC6, AC7, AC8: the skill steps that open a PR and push to it name the lease, by mode.
  {
    const pr = readFileSync(join(root, 'skills/desk-pr/SKILL.md'), 'utf8');
    const sec = pr.slice(pr.indexOf('### Before opening the PR, and before every push to it'), pr.indexOf('## 5. Stacked PRs'));
    const has = (s) => sec.includes(s);
    t('DS-912: desk-pr has the lease step', sec.length > 100, true);
    t('DS-912 AC6 AC7: no §4 Vercel, or the kind off, takes no lease', has('**§4 Vercel `none` or unset**') && has('the kind **`off`**') && has('no lease. Open and push as before.'), true);
    t('DS-912 AC1 AC2: on waits, and says it waits on the preview build', has('desk-env preview-slot --wait 100 "<label>"') && has('say you are waiting on the preview build'), true);
    t('DS-912 AC2: a worker\'s push-retry takes the same unit', has('`push-retry.mjs`, which takes the unit itself under the same'), true);
    t('DS-912 AC8: shadow never waits and logs a would-refuse', has('**`shadow`**: it never waits') && has('would-refuse naming every holder'), true);
    t('DS-912 AC4: the PR number goes on the unit after opening', has('desk-env lease renew <lease id> preview-build <team> --ttl 1200 --no-owner --label "<§0 GitHub repo>#<PR number>"'), true);
    const open = readFileSync(join(root, 'skills/desk-pr/references/opening.md'), 'utf8');
    const at = open.indexOf('### Open it');
    t('DS-912 AC1: opening takes the lease before gh pr create', open.indexOf('first take the preview-build lease', at) > at && open.indexOf('first take the preview-build lease', at) < open.indexOf('gh pr create --repo', at), true);
    const s5 = readFileSync(join(root, 'skills/desk-autopilot/references/worker-contract-stage-5.md'), 'utf8');
    t('DS-912 AC1: a worker\'s PR open takes the lease first', s5.includes('**Opening your PR takes the preview-build lease first too**'), true);
    const merging = readFileSync(join(root, 'skills/desk-autopilot/references/merging.md'), 'utf8');
    t('DS-912: merging.md states the lease, not the prose cap', merging.includes('takes a unit of its Vercel team\'s preview-build lease first') && !merging.includes('One preview build at a time'), true);
  }
  // DS-959 AC10: list --clashes lists each would-refuse of the last 7 days with its kind, key, time and both labels.
  {
    const d = fresh();
    mkdirSync(d, { recursive: true });
    const ago = (h) => new Date(Date.now() - h * 3600_000).toISOString();
    const wr = (kind, key, h, label, holders) => JSON.stringify({ at: ago(h), event: 'would-refuse', kind, key, units: 1, label, holders: holders.map((l) => ({ kind, key, label: l })) });
    writeFileSync(join(d, 'leases.log.jsonl'), `${[
      JSON.stringify({ at: ago(200), event: 'grant', kind: 'port', key: '3204' }),
      wr('port', '3204', 8 * 24, 'too old', ['h']),
      wr('port', '3204', 30, 'acme/desk-skills standing DS-806', ['acme/desk-skills standing DS-796']),
      JSON.stringify({ at: ago(20), event: 'refuse', kind: 'slot', key: 'test' }),
      wr('slot', 'test', 2, 'test ~/w/DS-1: bash t.sh', ['test ~/w/DS-2: bash t.sh', 'test ~/w/DS-3: bash t.sh']),
    ].join('\n')}\n`);
    const r = deskEnv(d, ['list', '--clashes']);
    t('DS-959 AC10 desk-env lease list --clashes exits 0 with a header and one row per would-refuse of the last 7 days',
      `${r.code} ${r.out.split('\n')[0]} ${r.out.split('\n').length - 1}`, '0 KIND\tKEY\tAT\tREQUESTER\tHOLDER 2');
    const rows = r.out.split('\n').slice(1).map((l) => l.split('\t'));
    t('DS-959 AC10 the rows, oldest first, with both labels', rows.map((x) => [x[0], x[1], Number.isFinite(Date.parse(x[2])), x[3], x[4]].join('|')).join('\n'),
      'port|3204|true|acme/desk-skills standing DS-806|acme/desk-skills standing DS-796\nslot|test|true|test ~/w/DS-1: bash t.sh|test ~/w/DS-2: bash t.sh; test ~/w/DS-3: bash t.sh');
    t('DS-959 --days reaches further back for a trial question that has waited', deskEnv(d, ['list', '--clashes', '--days', '9']).out.split('\n').length - 1, 3);
    t('DS-959 AC10 with no clash in the last 7 days it says so', deskEnv(fresh(), ['list', '--clashes']).out, 'no clashes in the last 7 days');
  }
  // The pass frees a PR's preview-build unit once its preview finishes (releasePreviews).
  {
    const lenv = { machineValue: (k) => (k === 'lease-kinds' ? ALL_ON : null), testLockSlots: () => 1, psRows: () => [] };
    const unit = (d, label) => pb(d, 'acme', label).out;
    const later = new Date(Date.now() + 60_000).toISOString();
    const d1 = fresh();
    unit(d1, 'acme/web#12');
    const freed = releasePreviews('acme', [{ pr: 12, label: 'acme/web#12', at: later, reason: 'preview finished' }], { env: lenv, dir: d1 });
    t('DS-913 AC1: a PR whose preview finished has its unit released', [freed, json(d1)], [{ freed: [12] }, []]);
    const rel = log(d1).find((e) => e.event === 'release');
    t('DS-913 AC1: the lease log names the PR and "preview finished"', `${rel?.label} ${rel?.reason}`, 'acme/web#12 preview finished');
    t('DS-913: the next PR\'s build then takes the unit', cli(d1, ['acquire', 'preview-build', 'acme', '--ttl', '1200', '--wait', '0', '--label', 'acme/web#13', '--no-owner']).code, 0);
    const d2 = fresh();
    unit(d2, 'acme/web#14');
    releasePreviews('acme', [{ pr: 14, label: 'acme/web#14', at: later, reason: 'preview finished: Vercel failed' }], { env: lenv, dir: d2 });
    t('DS-913 AC2: a failed preview releases its unit too, the log saying which check failed', [json(d2), log(d2).find((e) => e.event === 'release')?.reason], [[], 'preview finished: Vercel failed']);
    const d3 = fresh();
    unit(d3, 'acme/web#15');
    const before = new Date(Date.now() - 60_000).toISOString();
    t('DS-913: a unit taken again after the preview finished is kept for the build those checks are not', [releasePreviews('acme', [{ pr: 15, label: 'acme/web#15', at: before, reason: 'preview finished' }], { env: lenv, dir: d3 }), json(d3).map((l) => l.label)], [{ freed: [] }, ['acme/web#15']]);
    t('DS-913 AC3: a unit no finished preview names stays held', [releasePreviews('acme', [{ pr: 16, label: 'acme/web#16', at: later, reason: 'preview finished' }], { env: lenv, dir: d3 }), json(d3).map((l) => l.label)], [{ freed: [] }, ['acme/web#15']]);
    const d4 = fresh();
    age(d4, unit(d4, 'acme/web#17'), 1201);
    t('DS-913 AC4: a unit unreported for 1200 seconds has lapsed at the next lease command', json(d4), []);
    const lapse = log(d4).find((e) => e.event === 'lapse');
    t('DS-913 AC4: the lease log names the PR whose preview timed out', `${lapse?.kind} ${lapse?.label} ${lapse?.why}`, 'preview-build acme/web#17 TTL passed');
    const d5 = fresh();
    mkdirSync(d5, { recursive: true });
    writeFileSync(join(d5, 'leases.json'), '{not json');
    const bad = releasePreviews('acme', [{ pr: 18, label: 'acme/web#18', at: later, reason: 'preview finished' }], { env: lenv, dir: d5 });
    t('DS-913 AC6: an unreadable store is answered as unreadable, never thrown, for the pass to report', Object.keys(bad).join(), 'unreadable');
    // A lease directory under a plain file cannot be made: a failure that is not the store's, answered too.
    const d6 = join(fresh(), 'leases');
    writeFileSync(dirname(d6), 'a file');
    t('DS-913 AC6: any other lease failure is answered as failed, never thrown', Object.keys(releasePreviews('acme', [], { env: lenv, dir: d6 })).join(), 'failed');

    // End to end: a PR's check rollup as gh exports it, through the pass's PR status decision, into the
    // lease store. Vercel's own deploy status is a status context, its time its last state's.
    // Two PRs on one team hold a unit each only where the team has two preview-build slots.
    const d7 = fresh();
    const twoSlots = machineWith({ 'lease-kinds': ALL_ON, 'preview-build-slots': '2' });
    const held = [21, 22].map((pr) => pb(d7, 'acme', previewLabel('acme/web', { pr }), [], { DESK_MACHINE: twoSlots }).code);
    t('DS-913 AC1 end to end: both PRs hold a unit before the pass reads their checks', [held, json(d7).map((l) => l.label).join()], [[0, 0], 'acme/web#21,acme/web#22']);
    const after = (s) => new Date(Date.now() + s * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
    const rollup = {
      21: [{ __typename: 'StatusContext', context: 'Vercel', state: 'SUCCESS', startedAt: after(30), targetUrl: 'https://vercel.com/acme/web/1' },
        { __typename: 'CheckRun', name: 'Vercel Preview Comments', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: after(5), completedAt: after(6) },
        { __typename: 'CheckRun', name: 'tests', status: 'IN_PROGRESS', conclusion: '', startedAt: after(1), completedAt: '0001-01-01T00:00:00Z' }],
      22: [{ __typename: 'StatusContext', context: 'Vercel', state: 'PENDING', startedAt: after(2), targetUrl: 'https://vercel.com/acme/web/2' }],
    };
    // The fields of each check the pass keeps (pass.mjs readPrStatus), gh's zero time as none.
    const time = (s) => (s && !s.startsWith('0001-') ? s : null);
    const read = (pr) => ({ pr, state: 'OPEN', isDraft: false, merged_at: null, base_head: 'b1', at: after(60),
      checks: latestPerCheck(normaliseRollup(rollup[pr])).map((c) => ({ name: c.name, status: c.status, conclusion: c.conclusion, started: time(c.startedAt), completed: time(c.completedAt) })) });
    const steps = decidePrStatus({ tickets: { A: { key: 'A', state: 'done', result: { pr: 21 } }, B: { key: 'B', state: 'done', result: { pr: 22 } } }, dry: false, passAt: after(60), previews: true });
    const out = [];
    for (let r = steps.next(); !r.done;) {
      const a = r.value;
      if (a.type === 'out') out.push(a.line);
      r = steps.next(a.type === 'read-pr' ? read(a.pr) : a.type === 'free-previews'
        ? releasePreviews('acme', a.done.map((d) => ({ ...d, label: previewLabel('acme/web', { pr: d.pr }) })), { env: lenv, dir: d7 }) : undefined);
    }
    t('DS-913 AC1 end to end: the finished preview\'s unit is released and the pending one\'s held', json(d7).map((l) => l.label).join(), 'acme/web#22');
    t('DS-913 AC1 end to end: the lease log names the PR and "preview finished"', log(d7).filter((e) => e.event === 'release').map((e) => `${e.label} ${e.reason}`).join(), 'acme/web#21 preview finished');
    t('DS-913 AC1 end to end: the pass report says so', out.join('\n'), "preview builds: PR #21's preview finished, so its preview-build unit is free for the next build");
  }
  // The load and memory sampler a lock wait's lines carry, with fake readings.
  {
    const mac = ['vm.loadavg: { 2.47 1.98 1.75 }', 'kern.memorystatus_level: 37', 'kern.memorystatus_vm_pressure_level: 2',
      `vm.compressor_bytes_used: ${3 * 2 ** 30 + 2 ** 29}`, 'hw.memsize: 25769803776', 'vm.swapusage: total = 3072.00M  used = 1536.00M  free = 1536.00M  (encrypted)'].join('\n');
    const calls = [];
    const got = sampleLoad({ platform: 'darwin', run: (cmd, args) => { calls.push([cmd, ...args].join(' ')); return mac; } });
    t('DS-975 AC1 on macOS one sysctl read gives the load, free memory %, pressure, compressed, swap and total memory', [calls, got],
      [['sysctl vm.loadavg kern.memorystatus_level kern.memorystatus_vm_pressure_level vm.compressor_bytes_used hw.memsize vm.swapusage'],
        { load_1m: 2.47, mem_free_pct: 37, mem_pressure: 2, compressed_gb: 3.5, swap_used_gb: 1.5, mem_total_gb: 24 }]);
    const partial = Object.assign(new Error('exit 1'), { stdout: mac.split('\n').filter((l) => !l.startsWith('vm.compressor')).join('\n') });
    t('DS-975 AC6 a reading sysctl does not know is left empty, and the rest are kept',
      sampleLoad({ platform: 'darwin', run: () => { throw partial; } }), { load_1m: 2.47, mem_free_pct: 37, mem_pressure: 2, compressed_gb: null, swap_used_gb: 1.5, mem_total_gb: 24 });
    const none = { load_1m: null, mem_free_pct: null, mem_pressure: null, compressed_gb: null, swap_used_gb: null, mem_total_gb: null };
    t('DS-975 AC6 a sysctl that fails or times out leaves every reading empty', sampleLoad({ platform: 'darwin', run: () => { throw Object.assign(new Error('ETIMEDOUT'), { stdout: '' }); } }), none);
    const files = {
      '/p/loadavg': '0.82 0.61 0.40 2/1234 5678\n',
      '/p/meminfo': 'MemTotal:       16777216 kB\nMemFree:         1048576 kB\nMemAvailable:    4194304 kB\nSwapTotal:       2097152 kB\nSwapFree:        1048576 kB\nZswap:            524288 kB\n',
      '/p/pressure/memory': 'some avg10=1.25 avg60=0.50 avg300=0.10 total=12345\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n',
    };
    const read = (p) => { if (!(p in files)) throw new Error(`ENOENT ${p}`); return files[p]; };
    t('DS-975 AC1 on Linux /proc gives the load, MemAvailable of MemTotal, PSI, zswap, swap and total memory', sampleLoad({ platform: 'linux', proc: '/p', read }),
      { load_1m: 0.82, mem_free_pct: 25, mem_pressure: 1.25, compressed_gb: 0.5, swap_used_gb: 1, mem_total_gb: 16 });
    delete files['/p/pressure/memory']; delete files['/p/loadavg'];
    t('DS-975 AC6 on Linux an unreadable file leaves its readings empty', sampleLoad({ platform: 'linux', proc: '/p', read }),
      { load_1m: null, mem_free_pct: 25, mem_pressure: null, compressed_gb: 0.5, swap_used_gb: 1, mem_total_gb: 16 });
    t('DS-975 a wait line carries the class, worktree, seconds waited, queue and the three readings',
      waitFields({ cls: 'light', worktree: '/w/DS-1', waited: 40, queue: 2, sample: got }),
      { class: 'light', worktree: '/w/DS-1', wait_s: 40, queue: 2, load_1m: 2.47, mem_free_pct: 37, compressed_gb: 3.5 });
    t('DS-975 AC6 with no sample the readings are empty', waitFields({ cls: 'test', worktree: '/w', waited: 0, queue: 0, sample: null }),
      { class: 'test', worktree: '/w', wait_s: 0, queue: 0, load_1m: null, mem_free_pct: null, compressed_gb: null });
  }
  // DS-987 AC12: with lock-admission on, a pool's capacity is its floor plus the runs admission let in
  // above it that still run, never past its ceiling; shadow or off, the floor alone.
  {
    const d = join(S, 'admit-caps'); mkdirSync(d, { recursive: true });
    const rows = { 'lock-admission': 'on', 'test-lock-slots': '2', 'test-lock-max': '3', 'light-lock-slots': '1', 'light-lock-max': '3', 'test-cap': '4' };
    const capEnv = (r) => ({ machineValue: (k) => r[k] ?? null, testLockSlots: () => Number(r['test-lock-slots']), lockDir: () => d });
    const sleepers = [spawn('sleep', ['30'], { stdio: 'ignore' }), spawn('sleep', ['30'], { stdio: 'ignore' })];
    owners.push(...sleepers);
    const ledger = (lines) => writeFileSync(join(d, 'desk-admit.ledger'), lines.map((l) => `${l}\n`).join(''));
    // One live light admit, a heavy one whose run has exited, and shadow's would-admit, which grants nothing.
    ledger([`1800000000 light ${sleepers[0].pid} 16 10 admit`, '1800000000 heavy 999999 16 10 admit', `1800000000 light ${sleepers[1].pid} 16 10 headroom`]);
    const c = capacities(capEnv(rows));
    const p = slotPools(capEnv(rows));
    t('DS-987 AC12 one run let in above the light floor: the broker reports floor 1, ceiling 3, current 2', p.light, { floor: 1, ceiling: 3, current: 2 });
    t('DS-987 AC12 a heavy admit whose run has exited is not counted', p.heavy, { floor: 2, ceiling: 3, current: 2 });
    t('DS-987 AC12 the light slot lease draws on the current capacity', [c.light, poolOf('slot', 'light', c).capacity, poolOf('slot', 'browser', c).capacity], [2, 2, 1]);
    ledger([sleepers[0].pid, sleepers[1].pid, process.pid].map((p) => `1800000000 light ${p} 16 10 admit`));
    t('DS-987 AC12 three runs let in over a floor of 1: never past the ceiling of 3', capacities(capEnv(rows)).light, 3);
    t('DS-987 AC13 with lock-admission shadow, each pool is its floor alone', slotPools(capEnv({ ...rows, 'lock-admission': 'shadow' })), { heavy: { floor: 2, ceiling: 2, current: 2 }, light: { floor: 1, ceiling: 1, current: 1 } });
    t('DS-987 ps that cannot be read counts each admit by its pid alone, and the pool read does not fail',
      capacities({ ...capEnv(rows), psRows: () => { throw new Error('ps could not be read'); } }).light, 3);
    t('DS-987 a row that does not read is the floor alone',capacities(capEnv({ ...rows, 'light-lock-max': '0' })).light, 1);
  }
  // DS-983: run.sh's job tokens, a pool of test-lock-slots x test-cap behind the job-tokens row.
  {
    const jobRows = { 'job-tokens': 'on', 'test-lock-slots': '3', 'test-cap': '4' };
    const jenv = (r) => ({ machineValue: (k) => r[k] ?? null, testLockSlots: () => Number(r['test-lock-slots']) });
    const c = capacities(jenv(jobRows));
    t('DS-983 AC2 job-tokens on, test-lock-slots 3 and test-cap 4: the broker reports a job pool of 12', [c.job, poolOf('slot', 'job', c).pool, poolOf('slot', 'job', c).capacity], [12, 'slot:job', 12]);
    t('DS-983 a profile with no test-cap has one job token per heavy slot', capacities(jenv({ 'test-lock-slots': '3' })).job, 3);
    // The lever as job-token.mjs reads it, from a fixture machine profile.
    const lever = (rows) => spawnSync(process.execPath, [join(root, 'desk/bin/job-token.mjs'), 'lever'], { encoding: 'utf8', cwd: S, env: env({ DESK_MACHINE: rows ? machineWith(rows) : NO_MACHINE }) }).stdout.trim();
    t('DS-983 AC1 with no job-tokens row the lever reads as off, and on only as on', [lever(null), lever({ 'test-cap': '4' }), lever(jobRows)], ['off', 'off', 'on']);
    t('DS-983 AC6 a job-tokens row with an unknown value: the lever reads as off', lever({ 'job-tokens': 'maybe' }), 'off');
    t('DS-983 AC6 and the machine profile check names the row', profileProblems({ sizing: { 'job-tokens': { value: 'maybe' } } }).join(' | '),
      '`job-tokens` is "maybe": want on or off; job tokens stay off');
    t('DS-983 AC6 a job-tokens row of on or off passes the check', ['on', 'off'].map((value) => profileProblems({ sizing: { 'job-tokens': { value } } }).length), [0, 0]);
  }
  // With the slot kind on, a lock run that names its queue waits its turn for its pool, oldest
  // first. In-process against a scratch lease directory, real sleeping processes as owners, the light
  // pool one slot unless a case grows it.
  {
    const qenv = (kinds = 'slot=on') => ({ machineValue: (k) => (k === 'lease-kinds' ? kinds : null), testLockSlots: () => 1, psRows });
    const caps1 = { heavy: 1, light: 1, previewBuild: 1, mem: null };
    const ask = (d, o, { wt = '/w/a', cmd = 'c1', express = false, final = false, now = Date.now, caps = caps1, kinds, lane = null } = {}) =>
      tryAcquire({ kind: 'slot', key: 'light', units: 1, ttl: 600, label: `run ${o.pid}`, pid: o.pid, final, waited: final ? 60 : 0, queue: { worktree: wt, cmd, express } },
        { env: qenv(kinds), dir: d, caps, now, lane });
    const wants = (d) => (store(d).wants ?? []).map((w) => [w.owner.pid, w.left != null]);
    const holdOne = (d) => { const h = owner(); return { h, lease: ask(d, h, { wt: '/w/h', cmd: 'hold' }).lease }; };
    const free = (d, x) => release(x.lease.id, x.h.pid, { env: qenv(), dir: d });

    // AC1, AC2: A then B wait; a slot frees, and B asking first is refused while A gets it.
    {
      const d = fresh(); const x = holdOne(d); const a = owner(); const b = owner();
      const ra = ask(d, a); const rb = ask(d, b, { wt: '/w/b' });
      t('DS-981 AC2 each waiter is told its place in the queue and how many hold the pool', [ra.at, rb.at],
        [{ position: 1, waiting: 1, held: 1, capacity: 1 }, { position: 2, waiting: 2, held: 1, capacity: 1 }]);
      t('DS-981 a granted run holds no place: the holder left none', wants(d), [[a.pid, false], [b.pid, false]]);
      free(d, x);
      const late = ask(d, b, { wt: '/w/b' });
      t('DS-981 AC1 a slot frees and B, asking first, is refused: A waited longer', [late.lease, /served first/.test(late.refused), late.at?.position], [undefined, true, 2]);
      t('DS-981 AC1 A gets it, and leaves the queue', [!!ask(d, a).lease, wants(d)], [true, [[b.pid, false]]]);
    }
    // AC3, AC6: a run gives up at its deadline, and the same worktree and command back within 120 s keeps its place.
    {
      const d = fresh(); const x = holdOne(d); const a = owner(); const b = owner(); const a2 = owner();
      ask(d, a);
      ask(d, b, { wt: '/w/b' });
      const gave = ask(d, a, { final: true });
      t('DS-981 AC6 a run that gives up is told its place then', gave.at, { position: 1, waiting: 2, held: 1, capacity: 1 });
      t('DS-981 AC6 and its gave-up line names it', log(d).filter((e) => e.event === 'gave-up').map((e) => [e.position, e.waiting]), [[1, 2]]);
      t('DS-981 AC3 its place is kept, served to nobody', wants(d), [[a.pid, true], [b.pid, false]]);
      a.kill(); await exited(a);
      t('DS-981 AC3 the queue skips it while it is gone: B is first', ask(d, b, { wt: '/w/b' }).at.position, 1);
      const back = ask(d, a2, { now: () => Date.now() + 100_000 });
      t('DS-981 AC3 the same worktree and command asking again within 120 s takes its place back', [back.at, wants(d)], [{ position: 1, waiting: 2, held: 1, capacity: 1 }, [[a2.pid, false], [b.pid, false]]]);
      t('DS-981 AC3 the log says who took the place back from whom', log(d).filter((e) => e.event === 'rejoin').map((e) => [e.was.pid, e.owner.pid]), [[a.pid, a2.pid]]);
      free(d, x);
      t('DS-981 AC3 and it is served before B', [ask(d, b, { wt: '/w/b' }).lease, !!ask(d, a2).lease], [undefined, true]);
    }
    // AC3, AC4: a place past 120 s, or another command from the same worktree, joins at the back.
    {
      const d = fresh(); holdOne(d); const a = owner(); const b = owner(); const c = owner(); const a2 = owner();
      ask(d, a, { final: true }); ask(d, b, { wt: '/w/b' });
      t('DS-981 AC4 a different command from the same worktree joins at the back', ask(d, c, { cmd: 'c2' }).at, { position: 2, waiting: 2, held: 1, capacity: 1 });
      const late = ask(d, a2, { now: () => Date.now() + 121_000 });
      t('DS-981 AC3 past 120 s the place is gone, and the same command joins at the back', late.at?.position, 3);
      t('DS-981 AC3 the dropped place is logged', log(d).filter((e) => e.event === 'drop').map((e) => e.owner.pid), [a.pid]);
    }
    // AC5: a waiter whose owner exits is skipped when the slot frees, and its place dropped.
    {
      const d = fresh(); const x = holdOne(d); const a = owner(); const b = owner();
      ask(d, a); ask(d, b, { wt: '/w/b' });
      a.kill(); await exited(a);
      free(d, x);
      t('DS-981 AC5 the slot goes to B, past the waiter whose owner exited', !!ask(d, b, { wt: '/w/b' }).lease, true);
      t('DS-981 AC5 whose place is dropped, with why', [wants(d), log(d).filter((e) => e.event === 'drop').map((e) => [e.owner.pid, e.why])], [[], [[a.pid, 'owner exited']]]);
    }
    // The lock-order row: a repair's run goes ahead of the standing ones within its bounds with
    // fifo-repair-bounded, and shadow only logs what that would serve.
    {
      const oenv = (rows) => ({ machineValue: (k) => (k === 'lease-kinds' ? 'slot=on' : rows[k] ?? null), testLockSlots: () => 1, psRows });
      const askR = (d, o, { wt, repair = false, rows = {}, now = Date.now, final = false, express = false, lane = null }) => tryAcquire({ kind: 'slot', key: 'light', units: 1, ttl: 600, label: `run ${o.pid}`, pid: o.pid, final, waited: final ? 60 : 0,
        queue: { worktree: wt, cmd: 'c1', express, ...(repair ? { priority: 'repair' } : {}) } }, { env: oenv(rows), dir: d, caps: caps1, now, lane });
      const done = (d, o, r) => release(r.lease.id, o.pid, { env: qenv(), dir: d });
      const bounded = { 'lock-order': 'fifo-repair-bounded' };
      {
        const d = fresh(); const x = holdOne(d); const s1 = owner(); const s2 = owner();
        askR(d, s1, { wt: '/w/s1', rows: bounded }); askR(d, s2, { wt: '/w/s2', rows: bounded });
        free(d, x);
        t('DS-1150 AC1 standing runs only: the slot goes to them in arrival order', [askR(d, s2, { wt: '/w/s2', rows: bounded }).lease, !!askR(d, s1, { wt: '/w/s1', rows: bounded }).lease], [undefined, true]);
      }
      {
        const d = fresh(); const x = holdOne(d); const s1 = owner(); const s2 = owner(); const r = owner();
        askR(d, s1, { wt: '/w/s1', rows: bounded }); askR(d, s2, { wt: '/w/s2', rows: bounded });
        const rr = askR(d, r, { wt: '/w/r', repair: true, rows: bounded });
        t('DS-1150 AC2 a repair arriving after two standing runs is first in the queue', rr.at, { position: 1, waiting: 3, held: 1, capacity: 1 });
        t('DS-1150 AC2 a standing run is told it is behind the repair', askR(d, s1, { wt: '/w/s1', rows: bounded }).at.position, 2);
        free(d, x);
        t('DS-1150 AC2 the slot that frees goes to the repair, not to the older standing runs', [askR(d, s1, { wt: '/w/s1', rows: bounded }).lease, !!askR(d, r, { wt: '/w/r', repair: true, rows: bounded }).lease], [undefined, true]);
        t('DS-1150 AC2 each standing run it passed over is logged', log(d).filter((e) => e.event === 'pass-over').map((e) => [e.owner.pid, e.passed_over]), [[s1.pid, 1], [s2.pid, 1]]);
      }
      {
        // A starvation fixture: repairs keep arriving behind a standing run.
        const d = fresh(); const x = holdOne(d); const s = owner(); const r1 = owner(); const r2 = owner(); const r3 = owner();
        askR(d, s, { wt: '/w/s', rows: bounded });
        askR(d, r1, { wt: '/w/r1', repair: true, rows: bounded });
        free(d, x);
        const g1 = askR(d, r1, { wt: '/w/r1', repair: true, rows: bounded });
        askR(d, r2, { wt: '/w/r2', repair: true, rows: bounded });
        done(d, r1, g1);
        const g2 = askR(d, r2, { wt: '/w/r2', repair: true, rows: bounded });
        t('DS-1150 AC3 two repairs in turn are served before the standing run', [!!g1.lease, !!g2.lease], [true, true]);
        const r3at = askR(d, r3, { wt: '/w/r3', repair: true, rows: bounded });
        t('DS-1150 AC3 once passed over twice, the standing run is ahead of the repair that arrives next', [askR(d, s, { wt: '/w/s', rows: bounded }).at.position, r3at.at.position], [1, 2]);
        done(d, r2, g2);
        t('DS-1150 AC3 and the slot that frees goes to it, not to the repair', [askR(d, r3, { wt: '/w/r3', repair: true, rows: bounded }).lease, !!askR(d, s, { wt: '/w/s', rows: bounded }).lease], [undefined, true]);
      }
      {
        // An older standing run gives up while repairs pass a younger one twice, then takes its place back.
        const d = fresh(); const x = holdOne(d); const a = owner(); const b = owner(); const r1 = owner(); const r2 = owner();
        askR(d, a, { wt: '/w/a', rows: bounded }); askR(d, b, { wt: '/w/b', rows: bounded });
        askR(d, a, { wt: '/w/a', rows: bounded, final: true });
        askR(d, r1, { wt: '/w/r1', repair: true, rows: bounded });
        free(d, x);
        const g1 = askR(d, r1, { wt: '/w/r1', repair: true, rows: bounded });
        askR(d, r2, { wt: '/w/r2', repair: true, rows: bounded });
        done(d, r1, g1);
        const g2 = askR(d, r2, { wt: '/w/r2', repair: true, rows: bounded });
        const a2 = owner();
        t('DS-1150 AC1 standing runs keep arrival order among themselves: the older one that rejoins is ahead of the one repairs passed over',
          [!!g1.lease, !!g2.lease, askR(d, a2, { wt: '/w/a', rows: bounded }).at.position, askR(d, b, { wt: '/w/b', rows: bounded }).at.position], [true, true, 1, 2]);
      }
      {
        const d = fresh(); holdOne(d); const s = owner(); const r = owner();
        let taken = 0; const lane = () => { taken++; return true; };
        askR(d, s, { wt: '/w/s', express: true, rows: bounded });
        const rr = askR(d, r, { wt: '/w/r', repair: true, express: true, rows: bounded, lane });
        t('DS-1150 the express lane still goes to its oldest small run, not to a younger small repair', [rr.lane, taken, rr.at.position], [undefined, 0, 1]);
      }
      {
        const d = fresh(); const x = holdOne(d); const s = owner(); const r = owner();
        askR(d, s, { wt: '/w/s', rows: bounded });
        askR(d, r, { wt: '/w/r', repair: true, rows: bounded });
        const later = () => Date.now() + 121 * 60_000;
        t('DS-1150 AC4 under the standing wait cap, the repair is first', askR(d, s, { wt: '/w/s', rows: bounded }).at.position, 2);
        free(d, x);
        t('DS-1150 AC4 a standing run past the 2 h cap is served before the repair', [askR(d, r, { wt: '/w/r', repair: true, rows: bounded, now: later }).lease, !!askR(d, s, { wt: '/w/s', rows: bounded, now: later }).lease], [undefined, true]);
      }
      {
        const d = fresh(); holdOne(d); const s = owner(); const r = owner();
        const capped = { ...bounded, 'lock-standing-wait-cap-min': '1' };
        askR(d, s, { wt: '/w/s', rows: capped });
        t('DS-1150 AC4 lock-standing-wait-cap-min sets the cap', askR(d, r, { wt: '/w/r', repair: true, rows: capped, now: () => Date.now() + 2 * 60_000 }).at.position, 2);
      }
      {
        const shadow = { 'lock-order': 'shadow' };
        const d = fresh(); const x = holdOne(d); const s1 = owner(); const s2 = owner(); const r = owner();
        askR(d, s1, { wt: '/w/s1', rows: shadow }); askR(d, s2, { wt: '/w/s2', rows: shadow });
        const rr = askR(d, r, { wt: '/w/r', repair: true, rows: shadow });
        t('DS-1150 AC5 in shadow the queue order is unchanged: the repair stays last', rr.at.position, 3);
        free(d, x);
        const ws = askR(d, s1, { wt: '/w/s1', rows: shadow });
        t('DS-1150 AC5 in shadow the slot that frees goes to the oldest run', [askR(d, r, { wt: '/w/r', repair: true, rows: shadow }).lease, !!ws.lease], [undefined, true]);
        t('DS-1150 AC5 and a would-serve line records the order the bounded one would serve', log(d).filter((e) => e.event === 'would-serve').map((e) => [e.owner.pid, e.order.map((o) => [o.owner.pid, o.caller])]),
          [[s1.pid, [[r.pid, 'repair'], [s1.pid, 'standing'], [s2.pid, 'standing']]]]);
        t('DS-1150 AC5 nothing is passed over in shadow', log(d).filter((e) => e.event === 'pass-over').length, 0);
      }
      {
        const d = fresh(); holdOne(d); const s1 = owner(); const r = owner();
        askR(d, s1, { wt: '/w/s1' });
        t('DS-1150 with lock-order unset a repair queues like any run, and logs nothing', [askR(d, r, { wt: '/w/r', repair: true }).at.position, log(d).filter((e) => ['would-serve', 'pass-over'].includes(e.event)).length], [2, 0]);
      }
      t('DS-1150 a lock-order row the profile check does not know reads as fifo, and is named', profileProblems({ sizing: { 'lock-order': { value: 'bounded' } } }).join(' | '),
        '`lock-order` is "bounded": want fifo, shadow, fifo-repair-bounded; the lock queue stays first in, first out');
      t('DS-1150 each lock-order value passes the check', ['fifo', 'shadow', 'fifo-repair-bounded'].map((value) => profileProblems({ sizing: { 'lock-order': { value } } }).length), [0, 0, 0]);
    }
    // AC7: small runs take the express lane oldest first among them; a free pool slot goes to the oldest waiter.
    {
      const d = fresh(); const x = holdOne(d); const big = owner(); const s1 = owner(); const s2 = owner();
      let taken = 0; const lane = () => { taken++; return true; };
      ask(d, big, { wt: '/w/big' });
      ask(d, s1, { wt: '/w/s1', express: true });
      const younger = ask(d, s2, { wt: '/w/s2', express: true, lane });
      t('DS-981 AC7 the younger small run is refused the lane while an older one waits for it', [younger.lane, taken], [undefined, 0]);
      t('DS-981 AC7 the oldest small run takes the lane, and leaves the queue', [ask(d, s1, { wt: '/w/s1', express: true, lane }).lane, taken, wants(d).map(([p]) => p)], [true, 1, [big.pid, s2.pid]]);
      free(d, x);
      const s2Again = ask(d, s2, { wt: '/w/s2', express: true, lane: () => false });
      t('DS-981 AC7 the freed pool slot goes to the oldest pool waiter, not the small run asking first', [s2Again.lease, !!ask(d, big, { wt: '/w/big' }).lease], [undefined, true]);
    }
    // The heavy pool's repair lane (lock-repair-lane): with the row on, a repair's request names `express`
    // and its lane, which it takes only once the pool refuses it, oldest repair first; in shadow it is
    // given `wouldLane` instead, and logs one would-lane line and takes nothing.
    {
      const askH = (d, o, { wt, repair = false, lane = null, wouldLane = null, caps = caps1, now = Date.now }) => tryAcquire({ kind: 'slot', key: 'test', units: 1, ttl: 600, label: `run ${o.pid}`, pid: o.pid, final: false, waited: 0,
        queue: { worktree: wt, cmd: 'c1', express: repair && !!lane, ...(repair ? { priority: 'repair' } : {}) } }, { env: qenv(), dir: d, caps, now, lane, wouldLane });
      const laneOf = () => { const l = { taken: 0, fn: () => { l.taken++; return true; } }; return l; };
      {
        const d = fresh(); const r = owner(); const l = laneOf();
        t('DS-1654 a repair takes a free shared slot before the lane', [!!askH(d, r, { wt: '/w/r', repair: true, lane: l.fn }).lease, l.taken], [true, 0]);
      }
      {
        const d = fresh(); const h = owner(); const s = owner(); const r1 = owner(); const r2 = owner(); const l = laneOf();
        askH(d, h, { wt: '/w/h' });
        askH(d, s, { wt: '/w/s', lane: l.fn });
        t('DS-1654 a standing run the full pool refuses never takes the lane', [askH(d, s, { wt: '/w/s', lane: l.fn }).lane, l.taken], [undefined, 0]);
        askH(d, r1, { wt: '/w/r1', repair: true, lane: () => false });
        const younger = askH(d, r2, { wt: '/w/r2', repair: true, lane: l.fn });
        t('DS-1654 a younger repair is refused the lane while an older repair waits for it', [younger.lane, l.taken], [undefined, 0]);
        t('DS-1654 the oldest repair takes the lane ahead of the older standing run, and leaves the queue',
          [askH(d, r1, { wt: '/w/r1', repair: true, lane: l.fn }).lane, l.taken, (store(d).wants ?? []).map((w) => w.owner.pid)], [true, 1, [s.pid, r2.pid]]);
      }
      {
        const d = fresh(); const h = owner(); const s = owner(); const r1 = owner(); const r2 = owner();
        const wouldLane = () => ({ order_mode: 'fifo-repair-bounded' });
        askH(d, h, { wt: '/w/h' });
        askH(d, s, { wt: '/w/s', wouldLane });
        const first = askH(d, r1, { wt: '/w/r1', repair: true, wouldLane });
        askH(d, r1, { wt: '/w/r1', repair: true, wouldLane });
        askH(d, r2, { wt: '/w/r2', repair: true, wouldLane });
        const lines = log(d).filter((e) => e.event === 'would-lane');
        t('DS-1654 shadow: a repair the full pool refuses waits, and one would-lane line names it with its wait fields, once',
          [first.lease, first.at.position, lines.map((e) => [e.owner.pid, e.key, e.order_mode, e.held, e.capacity])], [undefined, 2, [[r1.pid, 'test', 'fifo-repair-bounded', 1, 1]]]);
      }
      {
        const jenv = (r) => ({ machineValue: (k) => r[k] ?? null, testLockSlots: () => Number(r['test-lock-slots']) });
        const rows = { 'test-lock-slots': '3', 'test-cap': '4' };
        const sized = (lane) => { const c = capacities(jenv(lane ? { ...rows, 'lock-repair-lane': lane } : rows)); return [c.heavy, c.job]; };
        t('DS-1654 AC4 with the row unset the heavy pool is test-lock-slots and the job pool test-lock-slots x test-cap', sized(null), [3, 12]);
        t('DS-1654 on adds test-cap job tokens for the lane and leaves the shared pool as it is; shadow and off add none',
          [sized('on'), sized('shadow'), sized('off')], [[3, 16], [3, 12], [3, 12]]);
        t('DS-1654 a lock-repair-lane row the profile check does not know reads as off, and is named', profileProblems({ sizing: { 'lock-repair-lane': { value: 'yes' } } }).join(' | '),
          '`lock-repair-lane` is "yes": want off, shadow or on; repairs get no lane of their own');
        t('DS-1654 each lock-repair-lane value passes the check', ['off', 'shadow', 'on'].map((value) => profileProblems({ sizing: { 'lock-repair-lane': { value } } }).length), [0, 0, 0]);
      }
      // AC3: a replay of a lease-log slice through the broker as the wrappers poll it, two shared slots:
      // each run's queued line (its worktree and caller) and the hold its grant and release lines gave it.
      // FIFO alone, then FIFO with the repair lane: [run, granted at (s), pool or lane].
      {
        const SLICE = [
          { at: 0, worktree: '/w/s1', caller: 'standing', hold_s: 100 },
          { at: 0, worktree: '/w/s2', caller: 'standing', hold_s: 100 },
          { at: 10, worktree: '/w/s3', caller: 'standing', hold_s: 50 },
          { at: 20, worktree: '/w/r1', caller: 'repair', hold_s: 30 },
          { at: 30, worktree: '/w/r2', caller: 'repair', hold_s: 30 },
          { at: 105, worktree: '/w/r0', caller: 'repair', hold_s: 5 },
          { at: 110, worktree: '/w/s4', caller: 'standing', hold_s: 20 },
          { at: 120, worktree: '/w/r3', caller: 'repair', hold_s: 10 },
        ];
        const replay = (laneOn) => {
          const d = fresh(), T0 = Date.now(), out = [], waiting = [];
          const runs = SLICE.map((x) => ({ ...x, o: owner(), end: null }));
          let laneBy = null, sec = 0;
          for (;;) {
            for (const r of runs) {
              if (r.end !== sec) continue;
              if (r.via === 'lane') laneBy = null; else release(r.lease.id, r.o.pid, { env: qenv(), dir: d });
              r.end = null;
            }
            waiting.push(...runs.filter((r) => r.at === sec));
            for (const r of [...waiting]) {
              const repair = r.caller === 'repair', express = laneOn && repair;
              const lane = express ? () => (laneBy ? false : ((laneBy = r), true)) : null;
              const g = tryAcquire({ kind: 'slot', key: 'test', units: 1, ttl: 600, label: r.worktree, pid: r.o.pid, final: false, waited: 0,
                queue: { worktree: r.worktree, cmd: 'c1', express, ...(repair ? { priority: 'repair' } : {}) } }, { env: qenv(), dir: d, caps: { ...caps1, heavy: 2 }, now: () => T0 + sec * 1000, lane });
              if (!g.lease && !g.lane) continue;
              Object.assign(r, { via: g.lane ? 'lane' : 'pool', lease: g.lease, end: sec + r.hold_s });
              waiting.splice(waiting.indexOf(r), 1);
              out.push([r.worktree.slice(3), sec, r.via]);
            }
            const next = runs.flatMap((r) => [r.at, r.end ?? Infinity]).filter((x) => x > sec && x < Infinity);
            if (!next.length) break;
            sec = Math.min(...next);
          }
          for (const r of runs) r.o.kill();
          return out;
        };
        t('DS-1654 AC3 the replay under FIFO serves the slice in arrival order, repairs waiting behind the standing runs', replay(false),
          [['s1', 0, 'pool'], ['s2', 0, 'pool'], ['s3', 100, 'pool'], ['r1', 100, 'pool'], ['r2', 130, 'pool'], ['r0', 150, 'pool'], ['s4', 155, 'pool'], ['r3', 160, 'pool']]);
        t('DS-1654 AC3 with the repair lane, each repair the full pool refuses takes the lane in turn, one takes a free shared slot first, and standing runs keep arrival order', replay(true),
          [['s1', 0, 'pool'], ['s2', 0, 'pool'], ['r1', 20, 'lane'], ['r2', 50, 'lane'], ['s3', 100, 'pool'], ['r0', 105, 'pool'], ['s4', 110, 'pool'], ['r3', 120, 'lane']]);
      }
    }
    // AC8: in shadow the queue is not used: every try is granted as today, and no place is kept.
    {
      const d = fresh(); const a = owner(); const b = owner();
      const both = [ask(d, a, { kinds: 'slot=shadow' }), ask(d, b, { wt: '/w/b', kinds: 'slot=shadow' })];
      t('DS-981 AC8 shadow grants each run with no queue', [both.map((r) => !!r.lease), both[1].shadow != null, store(d).wants], [[true, true], true, undefined]);
      // A small run the full pool would refuse, the only express waiter: with the queue in use it would take the lane.
      let taken = 0; const lane = () => { taken++; return true; };
      const small = ask(d, owner(), { wt: '/w/s', express: true, kinds: 'slot=shadow', lane });
      t('DS-981 AC8 shadow never offers the express lane: the run is granted from the pool as today', [!!small.lease, small.lane, small.shadow != null, taken], [true, undefined, true, 0]);
    }
    // AC9: admission lets one more run in above a full floor: A gets it, and B keeps waiting.
    {
      const d = fresh(); holdOne(d); const a = owner(); const b = owner();
      ask(d, a); ask(d, b, { wt: '/w/b' });
      let room = 1; const grown = () => ({ ...caps1, light: room });
      room = 2;
      t('DS-981 AC9 B, asking first once the pool grows by one, is refused: A waited longer', ask(d, b, { wt: '/w/b', caps: grown }).at, { position: 2, waiting: 2, held: 1, capacity: 2 });
      t('DS-981 AC9 A gets the slot above the floor, read under the store lock', !!ask(d, a, { caps: grown }).lease, true);
      t('DS-981 AC9 and B keeps waiting', [ask(d, b, { wt: '/w/b', caps: grown }).at, wants(d).map(([p]) => p)], [{ position: 1, waiting: 1, held: 2, capacity: 2 }, [b.pid]]);
    }
    // DS-998: with the kind on, a slot a run holds by its lock file with no lease counts as held.
    {
      const locks = fresh(); mkdirSync(join(locks, 'desk-light.lock.d'), { recursive: true });
      const holder = owner();
      writeFileSync(join(locks, 'desk-light.lock.d', 'pid'), `${holder.pid}\n`);
      const outside = (p) => lockFileHolders(locks, p.pool).map((h) => ({ label: `the lock file ${h.file}`, owner: h.pid == null ? null : { pid: h.pid } }));
      const askOn = (d, o, opts = {}) => tryAcquire({ kind: 'slot', key: 'light', units: 1, ttl: 600, label: `run ${o.pid}`, pid: o.pid, final: false, waited: 0, queue: { worktree: '/w/a', cmd: 'c1', express: false } },
        { env: qenv(opts.kinds), dir: opts.dir ?? fresh(), caps: caps1, outside });
      const a = owner();
      const r = askOn(fresh(), a);
      t('DS-998 AC1 every slot held by a lock file with no lease: the run is refused and waits', [r.lease, r.at, r.refused?.includes(`the lock file ${join(locks, 'desk-light.lock.d')} (pid ${holder.pid}, no lease)`)], [undefined, { position: 1, waiting: 1, held: 1, capacity: 1 }, true]);
      const sh = askOn(fresh(), a, { kinds: 'slot=shadow' });
      t('DS-998 in shadow the lock files are not read: granted with no would-refuse', [!!sh.lease, sh.shadow], [true, undefined]);
      holder.kill(); await exited(holder);
      t('DS-998 AC2 the holder has exited: its lock file holds nothing, and the run is granted', [lockFileHolders(locks, 'slot:light'), !!askOn(fresh(), a).lease], [[], true]);
    }
    {
      const locks = fresh(); mkdirSync(locks, { recursive: true });
      const live = owner(); const later = owner();
      writeFileSync(join(locks, 'desk-test.lock.pid'), `${live.pid}\n`);
      writeFileSync(join(locks, 'desk-test.lock.2.pid'), `${later.pid}\n`);
      const old = (Date.now() - 3_600_000) / 1000;
      utimesSync(join(locks, 'desk-test.lock.2.pid'), old, old); // written before its pid's process started: a reused pid
      writeFileSync(join(locks, 'desk-test.lock.3.pid'), '999999\n');
      mkdirSync(join(locks, 'desk-test.lock.4.d')); // taken, its pid not yet written
      mkdirSync(join(locks, 'desk-test.lock.5.d')); writeFileSync(join(locks, 'desk-test.lock.5.d', 'pid'), '');
      utimesSync(join(locks, 'desk-test.lock.5.d'), old, old); // its pid never written, over a minute ago
      writeFileSync(join(locks, 'desk-test.lock.6.pid'), ''); // a holder file whose write failed
      mkdirSync(join(locks, 'desk-light.lock.express.d')); writeFileSync(join(locks, 'desk-light.lock.express.d', 'pid'), `${live.pid}\n`);
      t('DS-998 a flock holder file names its live run; a reused or dead pid, an empty holder file and an old mkdir slot with no pid hold nothing; a fresh one holds',
        lockFileHolders(locks, 'slot:heavy').map((h) => [h.file.slice(locks.length + 1), h.pid]).sort(), [['desk-test.lock.4.d', null], ['desk-test.lock.pid', live.pid]]);
      t('DS-998 the express lane sits outside the light pool', lockFileHolders(locks, 'slot:light'), []);
      const none = fresh(); mkdirSync(none);
      t('DS-998 with no lock file held, ps is not read', lockFileHolders(none, 'slot:heavy', { rows: () => { throw new Error('read ps'); } }), []);
    }
    // DS-998 AC4, AC5: a grant line names the release the run's script comes from (its recorded commit), or unknown.
    {
      const made = fresh(); mkdirSync(join(made, 'releases', 'abc123', 'bin'), { recursive: true });
      const home = realpathSync(made); const rel = join(home, 'releases', 'abc123');
      writeFileSync(join(rel, 'release.json'), JSON.stringify({ commit: 'abc123def' }));
      t('DS-998 AC4 run from a release folder: its release.json commit', recordedCommit(home, join(rel, 'bin')), 'abc123def');
      writeFileSync(join(home, 'installed.json'), JSON.stringify({ commit: 'fedcba987' }));
      t('DS-998 AC4 outside a release folder: the installed commit', recordedCommit(home, join(root, 'desk', 'bin')), 'fedcba987');
      writeFileSync(join(rel, 'release.json'), '{not json');
      t('DS-998 AC5 a release record that does not read: none', [recordedCommit(home, join(rel, 'bin')), recordedCommit(fresh(), join(root, 'desk', 'bin'))], [null, null]);
    }
    // With lock-durable-requests on, a request marked resumable keeps its place when its owner leaves, and
    // a slot that frees for it waits lock-handoff-min (10 minutes here) for its resume.
    {
      const denv = (rows = {}) => ({ machineValue: (k) => ({ 'lease-kinds': 'slot=on', 'lock-durable-requests': 'on', ...rows })[k] ?? null, testLockSlots: () => 1, psRows });
      const askD = (d, o, { wt = '/w/a', final = false, now = Date.now, resume = null, rows = {}, repair = false } = {}) =>
        tryAcquire({ kind: 'slot', key: 'light', units: 1, ttl: 600, label: `run ${o.pid}`, pid: o.pid, final, waited: final ? 60 : 0,
          queue: { worktree: wt, cmd: 'c1', express: false, ...(repair ? { priority: 'repair' } : {}), ...(resume ? { resumable: { repo: 'acme__web', ticket: resume } } : {}) } }, { env: denv(rows), dir: d, caps: caps1, now });
      const holdD = (d, now = Date.now) => { const h = owner(); return { h, lease: askD(d, h, { wt: '/w/h', now }).lease }; };
      const freeD = (d, x, now = Date.now) => release(x.lease.id, x.h.pid, { env: denv(), dir: d, now });
      const events = (d, e) => log(d).filter((x) => x.event === e);
      // AC1, AC2, AC3: two waiters exit; the resumable one keeps its place, across a fresh read of the store.
      {
        const d = fresh(); const x = holdD(d); const r = owner(); const p = owner(); const b = owner();
        askD(d, r, { resume: 'DS-1' }); askD(d, p, { wt: '/w/p' });
        r.kill(); p.kill(); await exited(r); await exited(p);
        t('DS-1178 AC1 a resumable request whose owner exits keeps its place: B joins behind it', askD(d, b, { wt: '/w/b' }).at, { position: 2, waiting: 2, held: 1, capacity: 1, next: true });
        t('DS-1178 AC1 the kept place is logged', events(d, 'keep').map((e) => [e.owner.pid, e.resumable.ticket]), [[r.pid, 'DS-1']]);
        t('DS-1178 AC2 the request not marked resumable is dropped as today', events(d, 'drop').map((e) => [e.owner.pid, e.why]), [[p.pid, 'owner exited']]);
        const d2 = fresh(); mkdirSync(d2, { recursive: true }); writeFileSync(join(d2, 'leases.json'), readFileSync(join(d, 'leases.json')));
        t('DS-1178 AC3 a broker reading the store afresh serves the same order', [askD(d2, b, { wt: '/w/b' }).at.position, resumableRequests({ dir: d2 }).map((q) => q.ticket)], [2, ['DS-1']]);
        freeD(d, x);
        t('DS-1178 the slot that frees is held for the resume: B is refused', askD(d, b, { wt: '/w/b' }).at?.position, 2);
        const r2 = owner();
        const back = askD(d, r2, { wt: '/w/resume', resume: 'DS-1' });
        t('DS-1178 the resume takes its place back and is granted the held slot', [!!back.lease, events(d, 'resume').map((e) => [e.was.pid, e.owner.pid])], [true, [[r.pid, r2.pid]]]);
      }
      {
        // lock-order fifo-repair-bounded: a slot held for a resume is not taken by a repair that arrives after.
        const rows = { 'lock-order': 'fifo-repair-bounded' };
        const d = fresh(); const x = holdD(d); const r = owner(); const b = owner(); const q = owner();
        askD(d, r, { resume: 'DS-9', rows }); r.kill(); await exited(r);
        askD(d, b, { wt: '/w/b', rows });
        freeD(d, x);
        askD(d, b, { wt: '/w/b', rows });
        const g = askD(d, q, { wt: '/w/q', repair: true, rows });
        t('DS-1150 a repair does not take the slot held for an away request\'s resume', [g.lease, g.at?.position, events(d, 'offer').length], [undefined, 2, 1]);
        const back = askD(d, owner(), { wt: '/w/resume', resume: 'DS-9', rows });
        t('DS-1150 and when the resume comes, it is granted that slot ahead of the repair', [!!back.lease, askD(d, q, { wt: '/w/q', repair: true, rows }).lease], [true, undefined]);
      }
      {
        const d = fresh(); holdD(d); const r = owner(); const b = owner();
        askD(d, r, { resume: 'DS-1', rows: { 'lock-durable-requests': 'off' } }); r.kill(); await exited(r);
        t('DS-1178 with the lever off a resumable request is dropped as today', [askD(d, b, { wt: '/w/b', rows: { 'lock-durable-requests': 'off' } }).at.position, events(d, 'drop').map((e) => e.why)], [1, ['owner exited']]);
      }
      {
        const d = fresh(); holdD(d); const r = owner();
        const g = askD(d, r, { resume: 'DS-6', final: true });
        t('DS-1178 a resumable request that gives up keeps its place, away', [g.at.position, store(d).wants.map((w) => [w.away != null, w.left ?? null])], [1, [[true, null]]]);
        t('DS-1178 and is still first past the 120 s a given-up place has', askD(d, owner(), { wt: '/w/z', now: () => Date.now() + 200_000 }).at.position, 2);
      }
      // AC5, AC6: the resume never comes. Each slot that frees is offered, missed, then passed on; after two misses it goes to the back.
      {
        const d = fresh(); const T = Date.now(); const at = (m) => () => T + m * 60_000;
        const x = holdD(d, at(0)); const r = owner(); const b = owner(); const c = owner(); const e = owner(); const z = owner();
        askD(d, r, { resume: 'DS-2', now: at(0) }); r.kill(); await exited(r);
        askD(d, b, { wt: '/w/b', now: at(0) }); askD(d, c, { wt: '/w/c', now: at(0) });
        freeD(d, x, at(1));
        t('DS-1178 AC5 the slot that frees is offered to the away request, and the next request waits', [askD(d, b, { wt: '/w/b', now: at(2) }).at?.position, events(d, 'offer').length], [2, 1]);
        const gb = askD(d, b, { wt: '/w/b', now: at(13) });
        t('DS-1178 AC5 its resume has not started within the handoff limit: the slot goes to the next request', [!!gb.lease, events(d, 'miss').map((m) => m.misses)], [true, [1]]);
        t('DS-1178 AC5 and the first request keeps its place at the front: C, which arrived after it, is behind it', askD(d, c, { wt: '/w/c', now: at(14) }).at, { position: 2, waiting: 2, held: 1, capacity: 1, next: true });
        freeD(d, { h: b, lease: gb.lease }, at(15));
        t('DS-1178 AC5 the next slot that frees is offered to it again', [askD(d, c, { wt: '/w/c', now: at(16) }).lease, events(d, 'offer').length], [undefined, 2]);
        const gc = askD(d, c, { wt: '/w/c', now: at(27) });
        t('DS-1178 AC6 it misses a second time, and the slot goes on', [!!gc.lease, events(d, 'miss').map((m) => m.misses)], [true, [1, 2]]);
        askD(d, e, { wt: '/w/e', now: at(28) });
        freeD(d, { h: c, lease: gc.lease }, at(29));
        const ge = askD(d, e, { wt: '/w/e', now: at(30) });
        t('DS-1178 AC6 when the next slot frees it goes to the back of the queue, one line is logged, and the request behind it is served',
          [events(d, 'requeue').map((q) => q.owner.pid), !!ge.lease, store(d).wants.map((w) => w.owner.pid)], [[r.pid], true, [r.pid]]);
        freeD(d, { h: e, lease: ge.lease }, at(31));
        askD(d, z, { wt: '/w/z', now: at(32) });
        const gz = askD(d, z, { wt: '/w/z', now: at(43) });
        t('DS-1178 a request that misses again after going to the back keeps its place, idle, and the slot goes on',
          [!!gz.lease, resumableRequests({ dir: d }).map((q) => [q.ticket, q.misses]), events(d, 'idle').map((q) => [q.owner.pid, q.why])],
          [true, [['DS-2', 3]], [[r.pid, 'its resume missed the handoff again after going to the back of the queue, 3 misses in all, so it keeps its place but is offered no more slots']]]);
        freeD(d, { h: z, lease: gz.lease }, at(44));
        t('DS-1178 an idle request is offered no more slots, so it cannot hold them for ever: the next run is granted at once',
          [!!askD(d, owner(), { wt: '/w/y', now: at(45) }).lease, events(d, 'offer').length], [true, 3]);
        const r3 = owner();
        t('DS-1178 its resume still takes its place back', [!!askD(d, r3, { wt: '/w/resume', resume: 'DS-2', now: at(46) }).at, events(d, 'resume').map((q) => q.owner.pid)], [true, [r3.pid]]);
      }
      // A resumable run that takes back a plain given-up place from its worktree and command is resumable.
      {
        const d = fresh(); holdD(d); const q = owner(); const q2 = owner();
        askD(d, q, { wt: '/w/q', final: true });
        askD(d, q2, { wt: '/w/q', resume: 'DS-8' });
        t('DS-1178 a resumable run rejoining a given-up place marks it resumable', [events(d, 'rejoin').length, resumableRequests({ dir: d }).map((w) => w.ticket)], [1, ['DS-8']]);
      }
      // With nobody polling, the pass's move-on offers a slot that freed when its holder exited.
      {
        const d = fresh(); const x = holdD(d); const r = owner();
        askD(d, r, { resume: 'DS-3' }); r.kill(); await exited(r);
        x.h.kill(); await exited(x.h);
        t('DS-1178 advanceRequests offers a lapsed slot to the away request', advanceRequests({ env: denv(), dir: d }).map((q) => [q.ticket, q.away != null, q.offered != null]), [['DS-3', true, true]]);
      }
      // DS-1149: an offer whose room goes (the pool grew for a run headroom admission let in, which exited).
      {
        const d = fresh(); holdD(d); const r = owner();
        askD(d, r, { resume: 'DS-12' }); r.kill(); await exited(r);
        const offered = (light) => advanceRequests({ env: denv(), dir: d, caps: { ...caps1, light } }).map((q) => [q.offered != null, q.misses]);
        t('DS-1149 a slot offered to an away request is withdrawn once the pool has no room for it, with no miss, and offered again when it has',
          [offered(2), offered(1), events(d, 'withdraw').length, offered(2)], [[[true, 0]], [[false, 0]], 1, [[true, 0]]]);
      }
      // DS-1700 AC1: an offer wakes the batch of the ticket it is held for, and the wake is logged.
      {
        const d = fresh(); const x = holdD(d); const r = owner(); const b = owner();
        askD(d, r, { resume: 'DS-13' }); r.kill(); await exited(r);
        const woke = [];
        const wenv = { ...denv(), wakeBatch: (repo, ticket) => { woke.push([repo, ticket]); return `/exits/${ticket}.1.json`; } };
        freeD(d, x);
        tryAcquire({ kind: 'slot', key: 'light', units: 1, ttl: 600, label: 'run b', pid: b.pid, queue: { worktree: '/w/b', cmd: 'c1', express: false } }, { env: wenv, dir: d, caps: caps1 });
        t('DS-1700 AC1 the slot offered to an away request wakes its ticket\'s batch once, logged as wake with the file',
          [woke, events(d, 'wake').map((e) => [e.resumable.ticket, e.file])], [[['acme__web', 'DS-13']], [['DS-13', '/exits/DS-13.1.json']]]);
        tryAcquire({ kind: 'slot', key: 'light', units: 1, ttl: 600, label: 'run b', pid: b.pid, queue: { worktree: '/w/b', cmd: 'c1', express: false } }, { env: wenv, dir: d, caps: caps1 });
        t('DS-1700 a slot already offered wakes nothing again', woke.length, 1);
        // AC2: the pass ran with the offer standing and did not resume the ticket: the slot goes on at once.
        const [{ offered }] = resumableRequests({ dir: d });
        t('DS-1700 AC2 an offer made since the one declined is kept', declineOffers([{ repo: 'acme__web', ticket: 'DS-13', offered: '2000-01-01T00:00:00.000Z', why: 'x' }], { dir: d }), 0);
        const n = declineOffers([{ repo: 'acme__web', ticket: 'DS-13', offered, why: 'DS-13 is parked and this pass did not resume it' }], { dir: d });
        t('DS-1700 AC2 a declined offer is taken back, counted as a miss and logged with why, and the next request is granted at once',
          [n, resumableRequests({ dir: d }).map((q) => [q.offered, q.passed != null, q.misses]), events(d, 'decline').map((e) => e.why), !!askD(d, b, { wt: '/w/b' }).lease],
          [1, [[null, true, 1]], ['DS-13 is parked and this pass did not resume it'], true]);
      }
      {
        const d = fresh(); const x = holdD(d); const r = owner();
        askD(d, r, { resume: 'DS-14' }); r.kill(); await exited(r);
        freeD(d, x);
        const rows = advanceRequests({ env: { ...denv(), wakeBatch: () => { throw new Error('no exits folder'); } }, dir: d });
        t('DS-1700 AC3 a wake that cannot be made is logged and the offer stands, to miss after lock-handoff-min as before',
          [rows.map((q) => q.offered != null), events(d, 'wake').map((e) => e.failed)], [[true], ['no exits folder']]);
      }
      // desk-env's wakeBatch: a worker exit's file in the owning repo's exits folder, which the supervisor watches.
      {
        const home = fresh(); mkdirSync(home, { recursive: true });
        const wake = (repo, ticket) => spawnSync(process.execPath, ['--input-type=module', '-e',
          `import { wakeBatch } from ${JSON.stringify(join(root, 'desk/bin/desk-env.mjs'))}; console.log(wakeBatch(${JSON.stringify(repo)}, ${JSON.stringify(ticket)}));`],
        { encoding: 'utf8', cwd: home, env: { ...env(), HOME: home } });
        const none = wake('acme__web', 'DS-15');
        const ex = join(home, '.desk-autopilot', 'acme__web', 'exits');
        t('DS-1700 AC3 a repo with no autopilot state here has no supervisor to wake: nothing is written', [none.status !== 0, existsSync(join(home, '.desk-autopilot'))], [true, false]);
        mkdirSync(join(home, '.desk-autopilot', 'acme__web'), { recursive: true });
        const w = wake('acme__web', 'DS-15');
        t('DS-1700 AC1 wakeBatch writes <ticket>.<ts>w.json in the repo\'s exits folder, as a worker exit does, and leaves no temporary file',
          [w.status, /^DS-15\.\d+w\.json$/.test(readdirSync(ex).join(' ')), w.stdout.trim().startsWith(ex)], [0, true, true]);
        t('DS-1700 a repo or ticket that is not a safe name wakes nothing', [wake('../x', 'DS-1').status !== 0, wake('acme__web', '../DS-1').status !== 0, readdirSync(ex).length], [true, true, 1]);
      }
      // AC4: the pass drops the away request of an ended ticket; one whose run is live stays.
      {
        const d = fresh(); holdD(d); const r = owner(); const l = owner();
        askD(d, r, { resume: 'DS-4' }); askD(d, l, { wt: '/w/l', resume: 'DS-5' });
        r.kill(); await exited(r); advanceRequests({ env: denv(), dir: d });
        const gone = dropRequests([{ repo: 'acme__web', ticket: 'DS-4', why: 'DS-4 is done' }, { repo: 'acme__web', ticket: 'DS-5', why: 'DS-5 is done' }], { dir: d });
        t('DS-1178 AC4 the away request of an ended ticket is dropped with why; a live run\'s is kept', [gone, resumableRequests({ dir: d }).map((q) => q.ticket), events(d, 'drop').map((q) => q.why)], [1, ['DS-5'], ['DS-4 is done']]);
      }
      // slot-lease.mjs take --resumable marks the run's request.
      {
        const d = fresh(); const locks = fresh(); mkdirSync(locks, { recursive: true });
        holdD(d); const r = owner();
        const prof = machineWith({ 'lease-kinds': 'slot=on', 'lock-durable-requests': 'on' });
        const take = (resume) => spawnSync(process.execPath, [join(root, 'desk/bin/slot-lease.mjs'), 'take', 'light', '--pid', String(r.pid), '--timeout', '1', '--resumable', resume, '--', 'true'],
          { encoding: 'utf8', cwd: S, env: env({ DESK_LEASE_DIR: d, DESK_MACHINE: prof, DESK_LOCK_DIR: locks }) });
        t('DS-1178 slot-lease take --resumable: a run that gives up leaves its place for the ticket\'s resume', [take('acme__web:DS-7').status, resumableRequests({ dir: d }).map((q) => [q.repo, q.ticket, q.away != null])], [75, [['acme__web', 'DS-7', true]]]);
        t('DS-1178 a --resumable that is not <repo>:<ticket> is a usage error', take('DS-7').status, 2);
      }
      // DS-1149 AC1: lock-exit-resume's take tries for one second and leaves a resumable request away.
      {
        const d = fresh(); const locks = fresh(); mkdirSync(locks, { recursive: true });
        holdD(d); const r = owner();
        const prof = machineWith({ 'lease-kinds': 'slot=on', 'lock-durable-requests': 'on' });
        const run = (args) => spawnSync(process.execPath, [join(root, 'desk/bin/slot-lease.mjs'), ...args],
          { encoding: 'utf8', cwd: S, env: env({ DESK_LEASE_DIR: d, DESK_MACHINE: prof, DESK_LOCK_DIR: locks }) });
        const t0 = Date.now();
        const g = run(['take', 'light', '--pid', String(r.pid), '--timeout', '1', '--resumable', 'acme__web:DS-9', '--', 'true']);
        t('DS-1149 AC1 a take with --timeout 1 --resumable on a full pool gives up within seconds, its request kept away for the resume',
          [g.status, Date.now() - t0 < 15_000, resumableRequests({ dir: d }).map((q) => [q.repo, q.ticket, q.away != null, q.idle])], [75, true, [['acme__web', 'DS-9', true, null]]]);
        const w = owner();
        const wq = run(['take', 'light', '--pid', String(w.pid), '--timeout', '1', '--would-queue', 'acme__web:DS-10', '--', 'true']);
        t('DS-1149 AC4 a take --would-queue that waits logs a would-queue line naming its ticket, and keeps no request',
          [wq.status, events(d, 'would-queue').map((e) => [e.key, e.resumable.ticket]), resumableRequests({ dir: d }).map((q) => q.ticket)], [75, [['light', 'DS-10']], ['DS-9']]);
        t('DS-1149 a --would-queue that is not <repo>:<ticket> is a usage error', run(['take', 'light', '--pid', String(w.pid), '--would-queue', 'DS-10', '--', 'true']).status, 2);
        const n = run(['note', 'would-queue', 'test', '--pid', String(w.pid), '--waited', '0', '--resumable', 'acme__web:DS-11']);
        t('DS-1149 AC4 note would-queue logs the line for a run on the lock files', [n.status, events(d, 'would-queue').map((e) => e.resumable.ticket)], [0, ['DS-10', 'DS-11']]);
        t('DS-1149 note takes --resumable only on would-queue', run(['note', 'queued', 'test', '--pid', String(w.pid), '--waited', '0', '--resumable', 'acme__web:DS-11']).status, 2);
      }
    }
    // A store whose wants do not read is unreadable, so a lock run falls back to its lock files.
    {
      const d = fresh(); mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'leases.json'), JSON.stringify({ leases: [], wants: [{ pool: 'slot:light' }] }));
      t('DS-981 wants that do not read make the store unreadable', cli(d, ['list']).code, 4);
    }
  }

  // A process whose clock disagrees with the computer's changes nothing in the store.
  {
    const DAY = 86_400_000;
    const off = (ms) => ({ NODE_OPTIONS: `--import=${pathToFileURL(join(root, 'tests/lib/clock_off.mjs')).href}`, DESK_TEST_CLOCK_OFF_MS: String(ms) });
    const SAYS = "this process's clock disagrees with the computer's";
    const at = (d, ms, script, args) => {
      const r = spawnSync(process.execPath, [join(root, 'desk/bin', script), ...args], { encoding: 'utf8', cwd: S, env: env({ DESK_LEASE_DIR: d, ...off(ms) }) });
      return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
    };
    const PORT = ['acquire', 'port', '4101', '--ttl', '900', '--label', 'worker port'];
    for (const [name, ms] of [['200 days ahead', 200 * DAY], ['200 days behind', -200 * DAY], ['11 seconds ahead', 11_000]]) {
      const d = fresh(); const a = owner(); const pid = ['--pid', String(a.pid)];
      const id = cli(d, [...PORT, ...pid]).out;
      cli(d, ['acquire', 'mem', 'worker DS-1', '--ttl', '900', ...pid], { DESK_MACHINE: machineWith({ 'lease-kinds': ALL_ON, 'memory-ceiling-gb': '16' }) });
      const was = [readFileSync(join(d, 'leases.json'), 'utf8'), log(d).length];
      const runs = [['list'], ['acquire', 'port', '4102', '--ttl', '900', ...pid], ['renew', id, 'port', '4101', '--ttl', '900', ...pid], ['release', id, ...pid],
        ['force-release', id, '--reason', 'x'], ['reset', '--reason', 'x']].map((args) => at(d, ms, 'leases.mjs', args));
      t(`DS-2006 AC1 AC2 ${name}: every lease command exits 4, grants nothing and says the clocks disagree, naming no reset`,
        runs.map((r) => [r.code, r.out, r.err.includes(SAYS), r.err.includes('lease reset')]), runs.map(() => [4, '', true, false]));
      t(`DS-2006 AC1 ${name}: the port and memory leases stay as they were, nothing is logged and no file is left`,
        [store(d).leases.map((l) => l.kind), readFileSync(join(d, 'leases.json'), 'utf8') === was[0], log(d).length === was[1], readdirSync(d).sort()],
        [['port', 'mem'], true, true, ['leases.json', 'leases.log.jsonl']]);

      // AC3: the store's lock, held by a live process.
      const lockDir = join(d, 'leases.json.lock');
      mkdirSync(lockDir); writeFileSync(join(lockDir, 'pid'), `${a.pid}\n`);
      const r = at(d, ms, 'leases.mjs', ['list']);
      t(`DS-2006 AC3 ${name}: the store's lock a live process holds is not cleared`, [r.code, readFileSync(join(lockDir, 'pid'), 'utf8').trim() === String(a.pid)], [4, true]);
      rmSync(lockDir, { recursive: true, force: true });
    }

    // AC4: merges refuse with the kind on, and in shadow go without the lease and say why; a slot falls
    // back to its lock files, and its line there carries the computer's date.
    {
      const d = fresh(); const a = owner();
      const take = (rows) => {
        const r = spawnSync(process.execPath, [join(root, 'desk/bin/merge-lease.mjs'), 'take', '501', 'a'.repeat(40), '--repo', 'acme/web', '--base', 'main', '--by', 'test', '--pid', String(a.pid)],
          { encoding: 'utf8', cwd: root, env: env({ DESK_LEASE_DIR: d, DESK_MACHINE: machineWith(rows), ...off(200 * DAY) }) });
        return { code: r.status, ...JSON.parse(r.stdout) };
      };
      const on = take({ 'lease-kinds': 'merge=on' });
      t('DS-2006 AC4 with the merge kind on it does not merge, and says why with no reset', [on.code, on.lease, on.lines.length, on.lines[0].includes(SAYS), on.lines[0].includes('lease reset')], [4, null, 1, true, false]);
      const shadow = take({ 'lease-kinds': 'merge=shadow' });
      t('DS-2006 AC4 in shadow it merges without the lease and says why', [shadow.code, shadow.lease, shadow.unreadable, shadow.lines[0].startsWith('leases were unreadable') && shadow.lines[0].includes(SAYS)], [0, null, true, true]);
      const slot = at(d, 200 * DAY, 'slot-lease.mjs', ['take', 'light', '--pid', String(a.pid), '--timeout', '1', '--', 'true']);
      t('DS-2006 AC4 a slot run is sent to its lock files, as for a store that cannot be read', [slot.code, slot.err.includes(SAYS) && slot.err.includes('takes the light lock instead')], [4, true]);
      at(d, 200 * DAY, 'slot-lease.mjs', ['note', 'grant', 'light', '--pid', String(a.pid), '--waited', '0']);
      const lines = log(d);
      t('DS-2006 AC2 the grant line of its run there carries the computer\'s date', [lines.map((e) => e.event), lines.every((e) => Math.abs(Date.parse(e.at) - Date.now()) < 60_000)], [['grant'], true]);
    }

    // AC5: a clock within a second agrees, and a lease its live owner has not renewed since before a sleep
    // is still renewed on waking, and lapses at twice its TTL.
    {
      const d = fresh(); const a = owner(); const pid = ['--pid', String(a.pid)];
      const id = at(d, 1000, 'leases.mjs', [...PORT, ...pid]).out;
      const age = (secs) => { const s = store(d); s.leases[0].expires = new Date(Date.now() - secs * 1000).toISOString(); writeFileSync(join(d, 'leases.json'), JSON.stringify(s)); };
      age(600);
      t('DS-2006 AC5 a lease past its TTL after a sleep is renewed by its live owner', cli(d, ['renew', id, 'port', '4101', '--ttl', '900', ...pid]).code, 0);
      age(1000);
      cli(d, ['list']);
      t('DS-2006 AC5 and still lapses at twice its TTL', log(d).map((e) => [e.event, e.why ?? null]), [['grant', null], ['renew', null], ['lapse', 'hard lapse']]);
    }
  }

  // ---- the store lock under many takers.
  // A folder of commands put first on the PATH, each running the real one after `before` (shell lines).
  const shims = (names, before) => {
    const bin = fresh(); mkdirSync(bin, { recursive: true });
    for (const name of names) {
      const real = spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
      if (real) writeFileSync(join(bin, name), `#!/bin/sh\n${before(name)}\nexec '${real}' "$@"\n`, { mode: 0o755 });
    }
    return `${bin}:${process.env.PATH}`;
  };
  const node = (code, extra) => nodeAsync(['--input-type=module', '-e', code], extra);
  const bin = (f) => JSON.stringify(pathToFileURL(join(root, 'desk/bin', f)).href);

  // AC1: 40 processes over a pool of 20, each taking and releasing twice, on a machine whose ps is slow.
  {
    const d = fresh();
    const PATH = shims(['ps'], () => 'sleep 0.3');
    // The two sizes and ps are all the job pool reads, so 40 processes do not each load desk-env.
    const code = `import { acquire, capacities, release } from ${bin('leases.mjs')}; import { psRows } from ${bin('ps-rows.mjs')};
      const E = { machineValue: (k) => (k === 'test-cap' ? '2' : null), testLockSlots: () => 10, psRows };
      for (let i = 0; i < 2; i++) {
        const r = acquire({ kind: 'slot', key: 'job', units: 1, ttl: 600, label: 'job', pid: process.pid, wait: 120, queue: { worktree: '/w', cmd: String(process.pid), express: false } },
          { env: E, mode: 'on', caps: (e) => capacities(e ?? E), poll: 500 });
        if (r.code !== 0) throw new Error(r.why);
        release(r.lease.id, process.pid, { env: E });
      }`;
    const runs = await Promise.all(Array.from({ length: 40 }, () => node(code, { DESK_LEASE_DIR: d, PATH })));
    const bad = runs.filter((r) => r.code !== 0).map((r) => /Error: .*/.exec(r.err)?.[0] ?? r.err);
    t('DS-2071 AC1 40 processes taking and releasing at once: none gives up on the store lock', [bad.length, bad[0] ?? null], [0, null]);
    const events = log(d).map((e) => e.event);
    t('DS-2071 AC1 every take is granted and released, and nothing is left held', [events.filter((e) => e === 'grant').length, events.filter((e) => e === 'release').length, store(d).leases.length], [80, 80, 0]);
  }

  // AC1: a slot take, with a lock file held, headroom admission's ledger and a grant line's wait fields to read,
  // starts no command while it holds the store lock.
  {
    const d = fresh(); const locks = fresh(); mkdirSync(locks, { recursive: true });
    const a = owner(), b = owner(), c = owner();
    mkdirSync(join(locks, 'desk-test.lock.4.d')); writeFileSync(join(locks, 'desk-test.lock.4.d', 'pid'), `${a.pid}\n`);
    writeFileSync(join(locks, 'desk-admit.ledger'), `${Math.floor(Date.now() / 1000)} heavy ${b.pid} 1 1 admit\n`);
    const seen = join(S, `under-lock-${n++}`), ran = join(S, `ran-${n++}`);
    const PATH = shims(['ps', 'git', 'sysctl', 'vm_stat', 'lsof'], (name) => `echo ${name} >> '${ran}'\n[ "$(cat '${join(d, 'leases.json.lock', 'pid')}' 2>/dev/null)" = "$PPID" ] && echo "${name} $*" >> '${seen}'`);
    const extra = { DESK_LOCK_DIR: locks, PATH, DESK_MACHINE: machineWith({ 'lease-kinds': ALL_ON, 'test-lock-slots': '4', 'test-lock-max': '6', 'lock-admission': 'on' }) };
    cli(d, ['acquire', 'port', '4101', '--ttl', '900', '--pid', String(b.pid)], extra);
    const gone = owner();
    cli(d, ['acquire', 'port', '4102', '--ttl', '900', '--pid', String(gone.pid)], extra);
    gone.kill(); await exited(gone);
    const r = spawnSync(process.execPath, [join(root, 'desk/bin/slot-lease.mjs'), 'take', 'test', '--pid', String(c.pid), '--mode', 'on', '--timeout', '1', '--', 'true'], { encoding: 'utf8', cwd: S, env: env({ DESK_LEASE_DIR: d, ...extra }) });
    const g = log(d).filter((e) => e.event === 'grant').at(-1);
    t('DS-2071 AC1 the slot is granted, its line with its wait fields and hold time', [r.status, g?.owner?.pid === c.pid, g?.class, g?.queue, Number.isInteger(g?.hold_ms)], [0, true, 'test', 0, true]);
    const lapse = log(d).find((e) => e.event === 'lapse');
    t('DS-2071 a lapse logged with the grant is dated no later than it', [lapse?.key, lapse?.at <= g?.at], ['4102', true]);
    t('DS-2071 AC1 the take read ps, and ran no command while it held the store lock', [readFileSync(ran, 'utf8').includes('ps'), existsSync(seen) ? readFileSync(seen, 'utf8').trim().split('\n') : []], [true, []]);
  }

  // A process that starts after a taker read the process table, and is granted a lease while that taker
  // waits for the store lock, keeps its lease; so does a run that takes a lock file then.
  {
    const d = fresh(); const locks = fresh(); mkdirSync(locks, { recursive: true });
    const lockDir = join(d, 'leases.json.lock'); mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, 'pid'), `${process.pid}\n`);
    const read = join(S, `read-${n++}`);
    const asker = owner();
    const taking = node(`import * as E from ${bin('desk-env.mjs')}; import { tryAcquire } from ${bin('leases.mjs')}; import { lockFileRuns } from ${bin('suite-wait.mjs')}; import { writeFileSync } from 'node:fs';
      const env = { ...E, psRows: (...a) => { const r = E.psRows(...a); writeFileSync(${JSON.stringify(read)}, ''); return r; } };
      const r = tryAcquire({ kind: 'slot', key: 'test', units: 1, ttl: 600, label: 'asker', pid: ${asker.pid}, final: true, waited: 0 }, { env, caps: { heavy: 2 }, outside: lockFileRuns(${JSON.stringify(locks)}) });
      console.log(r.refused ?? 'granted');`, { DESK_LEASE_DIR: d });
    // Kept young, so a slow start never makes the lock stale.
    for (let i = 0; i < 1200 && !existsSync(read); i++) { utimesSync(lockDir, new Date(), new Date()); await sleep(50); }
    const late = owner(), later = owner();
    const start = startTimes([late.pid], psRows).get(late.pid);
    const now = new Date();
    writeFileSync(join(d, 'leases.json'), JSON.stringify({ leases: [{ id: 'L-late', kind: 'slot', key: 'test', pool: 'slot:heavy', units: 1, owner: { pid: late.pid, start }, label: 'late', ttl: 600, acquired: now.toISOString(), expires: new Date(now.getTime() + 600_000).toISOString() }] }));
    mkdirSync(join(locks, 'desk-test.lock.d')); writeFileSync(join(locks, 'desk-test.lock.d', 'pid'), `${later.pid}\n`);
    rmSync(lockDir, { recursive: true, force: true });
    const r = await taking;
    t('DS-2071 a lease and a lock file taken by processes that started while it waited both count', [existsSync(read), r.out.startsWith('all 2 heavy slots are held: late'), store(d).leases.map((l) => l.id)], [true, true, ['L-late']]);
  }

  // AC3: a wait that runs out says how long the lock has been held and by which command, where its holder says.
  {
    const d = fresh();
    const lockDir = join(d, 'leases.json.lock');
    const holder = spawn(process.execPath, ['--input-type=module', '-e', `import { withStore } from ${bin('leases.mjs')}; import { sleepSync } from ${bin('dir-lock.mjs')}; import { utimesSync } from 'node:fs';
      withStore(process.env.DESK_LEASE_DIR, () => { for (;;) { sleepSync(100); utimesSync(${JSON.stringify(lockDir)}, new Date(), new Date()); } });`, 'take', 'light'], { env: env({ DESK_LEASE_DIR: d }), stdio: 'ignore' });
    owners.push(holder);
    for (let i = 0; i < 1200 && !existsSync(join(lockDir, 'cmd')); i++) await sleep(50);
    const a = owner();
    const why = join(S, `why-${n++}`);
    const take = () => spawnSync(process.execPath, [join(root, 'desk/bin/slot-lease.mjs'), 'take', 'light', '--pid', String(a.pid), '--mode', 'on', '--timeout', '1', '--why', why, '--', 'true'], { encoding: 'utf8', cwd: S, env: env({ DESK_LEASE_DIR: d, DESK_STORE_LOCK_WAIT_MS: '1500' }) });
    const r = take();
    const said = readFileSync(why, 'utf8').trim();
    t('DS-2071 AC3 the fallback names the holder, how long it had held the lock and its command',
      [r.status, said.startsWith('store unreadable: ') && said.includes(`is held by pid ${holder.pid} past the 1.5s wait`), /\(held for \d+(\.\d)?s by \S*node .*take light\)$/.test(said)], [4, true, true]);
    holder.kill(); await exited(holder);
    // A holder of an older release writes no command.
    rmSync(lockDir, { recursive: true, force: true }); mkdirSync(lockDir); writeFileSync(join(lockDir, 'pid'), `${a.pid}\n`);
    take();
    t('DS-2071 AC3 where the command cannot be read it says how long alone', / past the 1\.5s wait \(held for \d+(\.\d)?s\)$/.test(readFileSync(why, 'utf8').trim()), true);
  }

  // AC2: a holder that died with the lock is cleared as soon as another process asks, well inside the stale limit.
  {
    const d = fresh(); const lockDir = join(d, 'leases.json.lock');
    const c = spawn(process.execPath, ['--input-type=module', '-e', `import { withStore } from ${bin('leases.mjs')}; withStore(process.env.DESK_LEASE_DIR, () => process.kill(process.pid, 'SIGKILL'));`], { env: env({ DESK_LEASE_DIR: d }), stdio: 'ignore' });
    await exited(c);
    const left = existsSync(lockDir), t0 = Date.now();
    const r = cli(d, ['list']);
    t('DS-2071 AC2 a lock whose holder was killed holding it is taken within the stale limit', [left, r.code, Date.now() - t0 < STORE_LOCK_MAX_AGE_MS], [true, 0, true]);
  }
} finally {
  for (const c of owners) c.kill();
  rmSync(S, { recursive: true, force: true });
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
