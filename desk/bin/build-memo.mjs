// One build of a desk-q view asks each outside question once. Inside oneBuild, runOnce answers a
// command it has already run in that build (same program, arguments and added environment) with the
// first run's result, a failure included, rather than starting it again. The memo lasts for that
// build only, so the next build reads git, launchctl and ps afresh. Outside a build every call runs.
//
// While reads are held (holdReads), no build starts a process synchronously: runOnce and heldRead
// answer from the last answer that landed (`PENDING` before the first), and start the read in the
// background when it has none or it was marked stale (staleReads). Each landing calls `landed`, which
// desk-q uses to draw again; `settle` builds a shell view again until nothing it asked is still out.
import { spawn, spawnSync } from 'node:child_process';

let memo = null;
// While reads are held: `answers` by key ({ value, gen }), `out` the reads running by key, `gen`
// bumped by staleReads, `asked` every runOnce key a build asked for (askedKeys).
let held = null;

// fn() run inside a build: the one already open, else one of its own.
export const oneBuild = (fn) => (memo ? fn() : newBuild(fn));

// fn() run with a memo of its own, for a read after a change: it starts empty and restores the outer one.
export function newBuild(fn) {
  const outer = memo;
  memo = new Map();
  try { return fn(); } finally { memo = outer; }
}

// run()'s result, remembered in the open build under `key` (any JSON value naming the command), a
// failure included; outside a build run() runs every time.
export function remember(key, run) {
  if (!memo) return run();
  const k = JSON.stringify(key);
  if (!memo.has(k)) memo.set(k, run());
  return memo.get(k);
}

// What a held read answers before its first answer lands: a run that did not start, so outOrNull
// reads it as null and a status check as failed.
export const PENDING = Object.freeze({ pending: true, status: null, signal: null, stdout: '', stderr: '', error: new Error('not read yet') });

// Holds reads from now on, until releaseReads. `landed(key)` is called as each read lands; called
// again while holding, it keeps what is held and only changes `landed`.
export function holdReads({ landed = () => {} } = {}) {
  if (held) held.landed = landed;
  else held = { answers: new Map(), out: new Map(), gen: 0, asked: new Set(), landed };
}
export const releaseReads = () => { held = null; };
// Every held answer is stale: the next build that asks one gets it while it is read again.
export const staleReads = () => { if (held) held.gen += 1; };
// fn() with nothing held, in a build of its own: for a change about to be made, which must act on
// what is so now, never on a held answer.
export function unheld(fn) {
  const h = held;
  held = null;
  try { return newBuild(fn); } finally { held = h; }
}
// Whether any held read is still out.
export const readsOut = () => (held?.out.size ?? 0) > 0;
// Resolves once no held read is out, those a landing starts included.
export async function readsLanded() {
  while (held?.out.size) await Promise.allSettled([...held.out.values()]);
}
// The keys of every held read asked since reads were held, for prefetch to start again.
export const askedKeys = () => (held ? [...held.asked].map((k) => JSON.parse(k)) : []);

// Slow read `key`: outside held reads, run() as remember runs it; inside, the held answer (`pending`
// before the first), with start() (a promise of the answer) begun when none is out and the answer is
// missing or stale. A start that throws lands as `pending`.
export function heldRead(key, run, start, pending = PENDING) {
  if (!held) return remember(key, run);
  const k = JSON.stringify(key);
  held.asked.add(k);
  return remember(key, () => {
    const a = held.answers.get(k);
    if ((!a || a.gen < held.gen) && !held.out.has(k)) begin(k, start, pending);
    return a ? a.value : pending;
  });
}
function begin(k, start, pending) {
  const h = held, gen = h.gen;
  const p = Promise.resolve().then(start).catch(() => pending).then((value) => {
    if (held !== h) return;
    h.answers.set(k, { value, gen });
    h.out.delete(k);
    h.landed(k);
  });
  h.out.set(k, p);
}

// spawnSync's result shape for `bin args`, from a process started without blocking: { status, signal,
// stdout, stderr, error }. Never rejects. `timeout` kills it as spawnSync's does, `error.code` ETIMEDOUT.
// At most ASYNC_AT_ONCE run at a time; the rest wait their turn.
const ASYNC_AT_ONCE = 8;
let running = 0;
const queued = [];
export function spawnAsync(bin, args = [], { env = process.env, timeout = 0 } = {}) {
  return new Promise((resolve) => {
    const go = () => {
      running += 1;
      let stdout = '', stderr = '', error = null, timedOut = false, child;
      const end = (r) => { running -= 1; queued.shift()?.(); resolve(r); };
      try { child = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { end({ status: null, signal: null, stdout, stderr, error: e }); return; }
      const timer = timeout ? setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeout) : null;
      child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
      child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
      child.on('error', (e) => { error = e; });
      child.on('close', (status, signal) => {
        if (timer) clearTimeout(timer);
        if (timedOut) error = Object.assign(new Error(`${bin} timed out`), { code: 'ETIMEDOUT' });
        end({ status: error ? null : status, signal, stdout, stderr, error });
      });
    };
    if (running < ASYNC_AT_ONCE) go(); else queued.push(go);
  });
}

// spawnSync's result for `bin args`, its output as text. `env` adds to this process's environment.
// While reads are held it is the held answer, read again in the background (heldRead).
export const runOnce = (bin, args = [], { env = null } = {}) => heldRead([bin, args, env],
  () => spawnSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env: { ...process.env, ...env } } : {}) }),
  () => spawnAsync(bin, args, { env: env ? { ...process.env, ...env } : process.env }));

// A held read under a name of its own, `[name]`, which prefetch can start by that name alone.
const named = new Map();
/**
 * @param {string} name
 * @param {() => any} run
 * @param {() => any} start
 * @param {any} [pending] what it answers before the first read lands, in run()'s own shape
 */
export function namedRead(name, run, start, pending = PENDING) {
  const read = () => heldRead([name], run, start, pending);
  named.set(JSON.stringify([name]), read);
  return read;
}

// Starts each key in `keys` (askedKeys's) while reads are held, as a build asking for it would, so a
// view built next finds it landed: a namedRead by its name, anything else as runOnce's [bin, args, env].
export function prefetch(keys) {
  if (!held) return;
  newBuild(() => {
    for (const k of keys) {
      const read = named.get(JSON.stringify(k));
      if (read) read();
      else if (Array.isArray(k) && typeof k[0] === 'string' && Array.isArray(k[1]) && k[1].every((a) => typeof a === 'string')) runOnce(k[0], k[1], { env: k[2] ?? null });
    }
  });
}

// build(), while reads are held, built again once the reads it asked for have landed, until it asks
// for none that are out or `rounds` builds have run. Each build has a memo of its own.
export async function settle(build, { rounds = 4 } = {}) {
  for (let i = 1; ; i++) {
    const out = newBuild(build);
    if (!readsOut() || i >= rounds) return out;
    await readsLanded();
  }
}

// stdout trimmed, or null when the command could not start or exited non-zero.
export const outOrNull = (r) => (r.error || r.status !== 0 ? null : String(r.stdout ?? '').trim());
