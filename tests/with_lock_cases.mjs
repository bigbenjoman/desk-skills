// The real-wrapper fixtures the with-lock lane and fallback suites share (test_with_lock_express.mjs,
// test_with_lock_repair.mjs, test_with_lock_fallback.mjs): a scratch directory, machine profiles, a PATH with no flock(1), the lease
// log, a one-shot run and a held run, and the lock's holders as the lock files and the pass see them.
// `prefix` names the scratch directory.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { scratch } from './scratch.mjs';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const script = join(root, 'desk', 'bin', 'with-lock.sh');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// A lock's holders in lock directory `locks` by where they hold it: pool slot numbers, and `lane` for
// the lane's lock. `lock` is the lock files' stem (`desk-test`, `desk-light`).
export const holding = (locks, lock, lane) => {
  const re = new RegExp(`^${lock.replace(/[.-]/g, '\\$&')}\\.lock(?:\\.(\\d+|${lane}))?(\\.d|\\.pid)$`);
  return readdirSync(locks).flatMap((f) => {
    const m = re.exec(f);
    if (!m) return [];
    const file = m[2] === '.d' ? join(locks, f, 'pid') : join(locks, f);
    const pids = existsSync(file) ? readFileSync(file, 'utf8').split(/\s+/).filter(Boolean).map(Number) : [];
    return pids.some(alive) ? [m[1] === lane ? lane : Number(m[1] ?? 1)] : [];
  }).sort();
};
// Who holds lock `locks` (`test`, `light`) as the pass and a waiting run see it (suite-wait.mjs
// lockHolders), with lock directory `dir` and environment `env`: its JSON text.
export const seenHolders = (dir, locks, env) => spawnSync('node', ['--input-type=module', '-e',
  `import { lockHolders } from ${JSON.stringify(join(root, 'desk', 'bin', 'suite-wait.mjs'))}; console.log(JSON.stringify([...lockHolders(process.argv[1], { locks: ${JSON.stringify(locks)} })]));`, dir],
{ env, encoding: 'utf8' }).stdout.trim();

export function wrapperCases(prefix) {
  const S = scratch(prefix);
  let n = 0;
  const next = () => n++;
  const fresh = (p) => { const d = join(S, `${p}${next()}`); mkdirSync(d, { recursive: true }); return d; };
  const profileText = (rows) => `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n${Object.entries(rows).map(([k, v]) => `| \`${k}\` | \`${v}\` | test |`).join('\n')}\n`;
  const machine = (rows) => { const p = join(S, `machine-${next()}.md`); writeFileSync(p, profileText(rows)); return p; };
  // A PATH with no flock(1), so the mkdir fallback runs wherever this does. Each tool is linked as its
  // executable (`type -P`, never a shell builtin's bare name): a light run's command runs as
  // locked-run.mjs's child, which finds `true` only as a file on PATH.
  const noFlock = fresh('bin');
  for (const tool of ['bash', 'sh', 'node', 'git', 'mkdir', 'cat', 'rm', 'mv', 'find', 'sleep', 'dirname', 'ps', 'true', 'pwd', 'sysctl']) {
    const at = spawnSync('bash', ['-c', `type -P ${tool}`], { encoding: 'utf8' }).stdout.trim();
    if (at.startsWith('/')) symlinkSync(at, join(noFlock, tool));
  }
  const hasFlock = spawnSync('sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).status === 0;
  const PATHS = [['mkdir', { PATH: noFlock }], ...(hasFlock ? [['flock', {}]] : [])];
  const log = (c) => (existsSync(join(c.leases, 'leases.log.jsonl')) ? readFileSync(join(c.leases, 'leases.log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const wl = (env, args) => spawnSync('bash', [script, ...args], { env, encoding: 'utf8' });
  const held = [];
  // A run that holds its lock until released: it starts once its command has written its mark.
  const hold = async (env, args, { ms = 10_000 } = {}) => {
    const mark = join(S, `held-${next()}`);
    const c = spawn('bash', [script, ...args, '--', 'sh', '-c', `: > '${mark}'; while [ ! -e '${mark}.go' ]; do sleep 0.05; done`], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; c.stderr.on('data', (d) => { err += d; });
    const h = { c, mark, t0: Date.now(), err: () => err, started: () => existsSync(mark), release: () => writeFileSync(`${mark}.go`, ''), done: new Promise((r) => c.on('exit', (code) => r(code))) };
    held.push(h);
    for (let i = 0; i < ms / 50 && !existsSync(mark); i++) await sleep(50);
    return h;
  };
  const cleanup = () => {
    for (const h of held) { h.release(); if (h.c.exitCode === null) h.c.kill(); }
    rmSync(S, { recursive: true, force: true });
  };
  return { S, next, fresh, machine, noFlock, PATHS, log, wl, hold, cleanup };
}
