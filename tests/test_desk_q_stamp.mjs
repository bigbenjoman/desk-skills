// suite: desk-q's state stamp watches only what the screen reads (a pass's own state writes reread nothing)
// layer: L2
// covers: desk/bin/desk-q-stamp.mjs desk/bin/desk-q-model.mjs desk/bin/build-memo.mjs
// The real interactive() with reads held, as desk-q runs, on injected input and output and a fake clock,
// against a fixture repo under a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT. Its batch is handed to
// the supervisor, so every reread asks launchctl (a fake one on PATH): rereads are counted by those starts.
// DS-1639 AC2: a pass replaces files in its state folder every few seconds, which moved the folder's own
// time, so the whole-folder stamp reread the queues on nearly every tick of a running pass.
import { scratch } from './scratch.mjs';
import cp from 'node:child_process';
import fs, {
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import {
  dirname,
  join,
} from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const NOW = Date.now();
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

const T = scratch('desk-q-stamp-');
mkdirSync(join(T, 'bin'));
writeFileSync(join(T, 'bin', 'launchctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_PLATFORM: 'darwin', DESK_SKILLS_DIR: join(T, 'skills'), DESK_LOCK_DIR: join(T, 'locks'), PATH: `${join(T, 'bin')}:${process.env.PATH}` };
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k.startsWith('AUTOPILOT_')) delete process.env[k];
Object.assign(process.env, env);
process.env.NO_COLOR = '1';
mkdirSync(env.DESK_LOCK_DIR, { recursive: true });
mkdirSync(env.DESK_HOME, { recursive: true });
fs.symlinkSync(BIN, join(env.DESK_HOME, 'bin'));
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');

const SLUG = 'acme__rho';
const QUEUE = join(env.DESK_HOME, 'repos', SLUG, 'queue.json');
const STATE = join(env.HOME, '.desk-autopilot', SLUG);
const iso = (ms) => new Date(ms).toISOString();
const dir = join(T, 'repos', 'rho');
mkdirSync(dir, { recursive: true });
mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', SLUG), { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', SLUG, 'config.md'),
  `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${dir}\` |\n\n`
  + '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `4500` |\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n| Batches run by | `supervisor` | `supervisor` |\n');
mkdirSync(dirname(QUEUE), { recursive: true });
writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: SLUG, concurrency: 2, supervised: true,
  tickets: { 'R-1': { key: 'R-1', added_at: iso(NOW - 3600000), lane: 'A', state: 'running', stage: '3/9' } } }));
for (const sub of ['orchestrators', 'logs']) mkdirSync(join(STATE, sub), { recursive: true });
const ORCH = join(STATE, 'orchestrators', 'q.json');
writeFileSync(ORCH, JSON.stringify({ queue: QUEUE, batch: SLUG, pid: 1, at: iso(NOW - 60000) }));
// A file only a pass reads, replaced as a pass replaces its state files: a temporary copy renamed over it.
const PASS_ONLY = join(STATE, 'pass-only.json');
const replace = (path, body) => { writeFileSync(`${path}.tmp`, body); fs.renameSync(`${path}.tmp`, path); };
replace(PASS_ONLY, '{"n":0}');

const seen = { spawns: [] };
for (const f of ['execFileSync', 'spawnSync', 'execSync', 'spawn', 'exec', 'execFile', 'fork']) {
  const real = cp[f];
  cp[f] = function counted(...a) { seen.spawns.push([a[0], ...(Array.isArray(a[1]) ? a[1] : [])].join(' ')); return real.apply(this, a); };
}
syncBuiltinESMExports();
const rereads = () => seen.spawns.filter((s) => s.startsWith('launchctl')).length;
const reset = () => { seen.spawns = []; };

const S = await import(join(BIN, 'desk-q-stamp.mjs'));
const Q = await import(join(BIN, 'desk-q.mjs'));

// ---- With no reads held (desk-ui's worker, a one-shot desk-q), the folder is stamped whole
t('with no reads held there are no read entries, so the folder is stamped whole', S.readEntries(STATE), null);
t('a write\'s temporary copy is scratch', S.scratch('health.json.tmp'), true);
t('and a state file is not', S.scratch('health.json'), false);

let now = NOW;
const input = new PassThrough();
Object.assign(input, { isTTY: true, setRawMode() {} });
const output = { buf: '', columns: 120, rows: 30, write(s) { this.buf += s; }, on() {}, removeListener() {} };
const ui = Q.interactive({ input, output, start: { kind: 'repo', slug: SLUG }, exit() {}, opener() {}, refreshMs: 25, probeMs: 600000,
  clock: () => now, probeWith: async () => ({ ran: false }), costWith: () => ({ started: false }), holdsReads: true });
await sleep(800);

t('the screen\'s builds read the orchestrators folder', S.readEntries(STATE)?.has('orchestrators'), true);
t('and never the pass\'s own file', S.readEntries(STATE)?.has('pass-only.json'), false);

// ---- AC2: a pass replacing a file the screen never reads rereads nothing, though the folder's time moves
reset();
for (let i = 1; i <= 6; i++) { replace(PASS_ONLY, `{"n":${i}}`); await sleep(40); }
await sleep(100);
t('AC2 a pass replacing its own state file rereads no queue', rereads(), 0);

// ---- A file added to the state folder rereads once, as a new park or exit may be what the screen shows next
reset();
writeFileSync(join(STATE, 'new-entry.json'), '{}');
await sleep(150);
t('a file added to the state folder rereads the queues', rereads() >= 1, true);

// ---- A replaced file the screen reads rereads, as before
reset();
replace(ORCH, JSON.stringify({ queue: QUEUE, batch: SLUG, pid: 1, at: iso(NOW - 1000) }));
await sleep(150);
t('a replaced file the screen reads rereads the queues', rereads() >= 1, true);

// ---- And the clock still rereads everything once REREAD_MS has passed
reset();
await sleep(150);
const before = rereads();
now += Q.REREAD_MS;
await sleep(150);
t('REREAD_MS on, the queues are reread', rereads() > before, true);

ui.finish(0);
console.log(fails ? `${fails} FAILED` : 'all desk-q state stamp checks passed');
process.exit(fails ? 1 : 0);
