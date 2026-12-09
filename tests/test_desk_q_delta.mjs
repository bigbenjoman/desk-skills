// suite: desk-q delta (only what changed in a repo's batch since the caller's last call)
// layer: L2
// covers: desk/bin/desk-q-delta.mjs
// One repo with a standing batch, its queue and heartbeat under a throwaway HOME, DESK_HOME and
// DESK_CONFIG_ROOT; `desk-q delta` runs as a command against them. Nothing touches your real state.
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const T = scratch('desk-q-delta-');
const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_PLATFORM: 'win32', DESK_LOCK_DIR: join(T, 'locks') };
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k.startsWith('AUTOPILOT_') || k.startsWith('CLAUDE_')) delete process.env[k];
Object.assign(process.env, env);
mkdirSync(env.DESK_LOCK_DIR, { recursive: true });
mkdirSync(env.DESK_HOME, { recursive: true });
symlinkSync(join(ROOT, 'desk', 'bin'), join(env.DESK_HOME, 'bin'));
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');

const SLUG = 'acme__delta';
const REPO = join(T, 'repos', 'delta');
mkdirSync(REPO, { recursive: true });
spawnSync('git', ['init', '-q', REPO]);
spawnSync('git', ['-C', REPO, 'remote', 'add', 'origin', 'https://github.com/acme/delta.git']);
mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', SLUG), { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', SLUG, 'config.md'),
  `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${REPO}\` |\n\n` +
  '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n| Batches run by | `supervisor` | `session` |\n');
const QUEUE = join(env.DESK_HOME, 'repos', SLUG, 'queue.json');
const STATE = join(env.HOME, '.desk-autopilot', SLUG);
mkdirSync(dirname(QUEUE), { recursive: true });
mkdirSync(join(STATE, 'orchestrators'), { recursive: true });
const NOW = Date.now();
const iso = (m) => new Date(NOW + m * 60000).toISOString();
const queue = (tickets) => writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: 'delta-batch', concurrency: 2, supervised: false,
  tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, added_at: iso(-600), ...v }])) }));
writeFileSync(join(STATE, 'orchestrators', `${QUEUE.replace(/[^A-Za-z0-9]/g, '-')}.json`),
  JSON.stringify({ queue: QUEUE, batch: 'delta-batch', pid: 1, at: iso(-1), pass: iso(-1), next: iso(4), session: 's1' }));

// A done ticket whose PR is open, its one check in `conclusion` (null: still running).
const withPr = (pr, conclusion) => ({ state: 'done', lane: 'A', result: { pr },
  pr_status: { pr, state: 'OPEN', head: 'abc', at: iso(-1), checks: [{ name: 'tests', status: conclusion ? 'completed' : 'in_progress', conclusion }] } });
const delta = (...args) => {
  const p = spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'desk-q.mjs'), 'delta', 'delta', ...args], { cwd: REPO, encoding: 'utf8', env: { ...process.env, DESK_REPO_DIR: REPO } });
  return { code: p.status, out: p.stdout, err: p.stderr.trim() };
};
const lines = (r) => r.out.trim().split('\n').filter(Boolean);

queue({ 'D-1': { state: 'running', lane: 'A' }, 'D-2': withPr(12, null), 'D-3': { state: 'triaged', lane: 'A' } });
let r = delta('--session', 's1');
t('the first call records the view and prints nothing', `${r.code} ${JSON.stringify(r.out)} ${r.err}`, '0 "" ');

// AC4: an unchanged queue prints nothing, exit 0
r = delta('--session', 's1');
t('DS-1440 AC4 an unchanged queue: nothing printed, exit 0', `${r.code} ${JSON.stringify(r.out)}`, '0 ""');

// AC5: one line per change, naming the ticket or PR and what changed
queue({ 'D-1': { state: 'parked', lane: 'A', park: { question: 'Which plan?', since: iso(0) } }, 'D-2': withPr(12, 'failure'), 'D-3': { state: 'triaged', lane: 'A' } });
r = delta('--session', 's1');
t('DS-1440 AC5 a ticket that parked: named, with its question', lines(r).includes('D-1: parked: Which plan?'), true);
t('DS-1440 AC5 a PR that turned red: named', lines(r).includes('D-2: PR #12 turned red'), true);
t('DS-1440 AC5 one line per change, neither said again as a needs-you item', lines(r).length, 2);
t('DS-1440 AC4 and the next call, with nothing changed since, prints nothing', JSON.stringify(delta('--session', 's1').out), '""');

r = delta('--session', 's2');
t('another session has its own last call: its first prints nothing', JSON.stringify(r.out), '""');

const parked = { state: 'parked', lane: 'A', park: { question: 'Which plan?', since: iso(0) } };
queue({ 'D-1': parked, 'D-2': withPr(12, 'success'), 'D-3': { state: 'failed', lane: 'A' } });
const { addAsk } = await import('../desk/bin/asks.mjs');
addAsk(STATE, 'Sign in to the staging dashboard', NOW);
r = delta('--session', 's1');
t('DS-1440 AC5 a PR that turned green: named', lines(r).includes('D-2: PR #12 turned green'), true);
t('DS-1440 AC5 a new needs-you item: named, with what it needs', lines(r).some((l) => /^needs you: .*Sign in to the staging dashboard/.test(l)), true);
t('DS-1440 AC5 a ticket newly under Needs you: named', lines(r).includes('needs you: D-3: failed'), true);
t('DS-1440 AC5 those three changes, one line each; a green PR still open leaves the batch moving', `${lines(r).length} ${lines(r).some((l) => / went idle$/.test(l))}`, '3 false');

// Its PR merged, nothing is left for a pass or the merge driver (batchIdle).
const merged = withPr(12, 'success');
merged.pr_status.state = 'MERGED';
queue({ 'D-1': parked, 'D-2': merged, 'D-3': { state: 'failed', lane: 'A' } });
r = delta('--session', 's1');
t('DS-1440 AC5 the batch, with nothing left a pass can move, went idle: that line alone', lines(r).join(' | '), 'batch delta-batch went idle');
t('DS-1440 AC4 then nothing again', JSON.stringify(delta('--session', 's1').out), '""');
t('the other session sees every change since its own last call', lines(delta('--session', 's2')).length, 3);

r = spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'desk-q.mjs'), 'delta'], { cwd: REPO, encoding: 'utf8', env: process.env });
t('no repo named: usage, exit 2', `${r.status} ${/desk-q delta <repo>/.test(r.stderr)}`, '2 true');

process.exit(fails ? 1 : 0);
