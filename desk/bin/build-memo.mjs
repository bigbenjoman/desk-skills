// One build of a desk-q view asks each outside question once. Inside oneBuild, runOnce answers a
// command it has already run in that build (same program, arguments and added environment) with the
// first run's result, a failure included, rather than starting it again. The memo lasts for that
// build only, so the next build reads git, launchctl and ps afresh. Outside a build every call runs.
//
// While reads are held (holdReads), no build starts a process synchronously: runOnce and heldRead
// answer from the last answer that landed (`PENDING` before the first), and start the read in the
// background when it has none or it was marked stale (staleReads). Each landing calls `landed`, which
// desk-q uses to draw again; `settle` builds a shell view again until nothing it asked is still out.
//
// While reads are held, every synchronous file read made inside a build (readFileSync, existsSync,
// statSync, lstatSync, readdirSync of a path) is also answered from the refresh's index of what it read:
// the first build after a refresh reads each path once, and every build after it reads none until the
// next staleReads or freshFiles. A write to a path through fs drops that path and its folder from the index.
import {
  keepAnswer,
  keptAnswer,
} from './git-answers.mjs';
import {
  spawn,
  spawnSync,
} from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import {
  dirname,
  resolve,
} from 'node:path';
import { isDeepStrictEqual } from 'node:util';

let memo = null;
// While reads are held: `answers` by key ({ value, gen }), `out` the reads running by key, `gen`
// bumped by staleReads, `asked` every runOnce key a build asked for, last asked last (askedKeys), `files` heldFile's,
// `disk` the index of sync file reads by call ({ value } or { error }), `paths` its calls by path.
let held = null;
// While above 0, file reads go to the disk whatever is held (freshRead).
let bypass = 0;
// The keys the build settleRead is running asks for, while it runs.
let asking = null;

// fn() run inside a build: the one already open, else one of its own.
export const oneBuild = (fn) => (memo ? fn() : newBuild(fn));

// fn() run with a memo of its own, for a read after a change: it starts empty and restores the outer one.
export function newBuild(fn) {
  const outer = memo;
  memo = new Map();
  try { return fn(); } finally { memo = outer; }
}

// Whether a build is open, for a saving only a build may make.
export const inBuild = () => memo !== null;

// run()'s result, remembered in the open build under `key` (any JSON value naming the command), a
// failure included; outside a build run() runs every time.
export function remember(key, run) {
  if (!memo) return run();
  const k = JSON.stringify(key);
  if (!memo.has(k)) memo.set(k, run());
  return memo.get(k);
}

// A WeakMap that lasts as long as the open build, for a value worked out from an object a build asks
// of more than once (desk-q-model.mjs forecastOf's, by batch); null outside a build, so nothing is kept.
// A build after held reads land, over the same objects, starts with an empty one.
const builtFor = new WeakMap();
export function buildObjects() {
  if (!memo) return null;
  if (!builtFor.has(memo)) builtFor.set(memo, new WeakMap());
  return builtFor.get(memo);
}

// What a held read answers before its first answer lands: a run that did not start, so outOrNull
// reads it as null and a status check as failed.
export const PENDING = Object.freeze({ pending: true, status: null, signal: null, stdout: '', stderr: '', error: new Error('not read yet') });

// Holds reads from now on, until releaseReads. `landed(key, changed)` is called as each read lands,
// `changed` false where it landed with the answer already held; called again while holding, it keeps
// what is held and only changes `landed`.
export function holdReads({ landed = () => {} } = {}) {
  indexFiles();
  if (held) held.landed = landed;
  else held = { answers: new Map(), out: new Map(), gen: 0, asked: new Set(), files: new Map(), disk: new Map(), paths: new Map(), landed };
}
export const releaseReads = () => { held = null; };
const forgetAll = (h) => { h.files.clear(); h.disk.clear(); h.paths.clear(); };
// Every held answer is stale: the next build that asks one gets it while it is read again, and reads
// each held file afresh. Past HELD_MAX, the answers asked longest ago are dropped.
export const HELD_MAX = 1000;
export const staleReads = () => {
  if (!held) return;
  held.gen += 1;
  forgetAll(held);
  for (const k of held.asked) {
    if (held.asked.size <= HELD_MAX) break;
    if (held.out.has(k)) continue;
    held.asked.delete(k);
    held.answers.delete(k);
  }
};
// Every held file is read afresh by the next build that asks it: after a change desk-q made itself.
export const freshFiles = () => { if (held) forgetAll(held); };
// fn() with every file read it makes going to the disk, never the index: for a check of whether
// anything changed (desk-q's state stamp).
export function freshRead(fn) {
  bypass += 1;
  try { return fn(); } finally { bypass -= 1; }
}

// The index of sync file reads (see the top of this file), wrapped round fs once, on the first holdReads.
// A read outside a build, with nothing held, of a file descriptor, or under freshRead goes to the disk.
const INDEXED = ['readFileSync', 'existsSync', 'statSync', 'lstatSync', 'readdirSync'];
// Each write and the arguments that name the paths it changes.
const WRITES = { writeFileSync: 1, appendFileSync: 1, renameSync: 2, copyFileSync: 2, unlinkSync: 1, rmSync: 1, rmdirSync: 1, mkdirSync: 1, utimesSync: 1, symlinkSync: 2 };
let indexed = false;
function indexFiles() {
  if (indexed) return;
  indexed = true;
  for (const name of INDEXED) {
    const real = fs[name];
    fs[name] = function (p, ...rest) {
      if (!held || !memo || bypass || typeof p !== 'string') return real.call(this, p, ...rest);
      const path = resolve(p);
      const k = JSON.stringify([name, path, rest]);
      let a = held.disk.get(k);
      if (!a) {
        try { a = { value: real.call(this, p, ...rest) }; } catch (error) { a = { error }; }
        held.disk.set(k, a);
        if (!held.paths.has(path)) held.paths.set(path, new Set());
        held.paths.get(path).add(k);
      }
      if (a.error) throw a.error;
      return Array.isArray(a.value) ? a.value.slice() : a.value;
    };
  }
  for (const [name, n] of Object.entries(WRITES)) {
    const real = fs[name];
    if (typeof real !== 'function') continue;
    fs[name] = function (...args) {
      try { return real.apply(this, args); } finally { if (held) for (const p of args.slice(0, n)) forgetPath(p); }
    };
  }
  // A file opened for anything but reading may be written through its descriptor.
  const open = fs.openSync;
  fs.openSync = function (p, flags = 'r', ...rest) {
    try { return open.call(this, p, flags, ...rest); } finally { if (held && flags !== 'r' && flags !== 'rs' && flags !== 0) forgetPath(p); }
  };
  syncBuiltinESMExports();
}
// Path `p` and its folder out of the index, as a write to it changed both.
function forgetPath(p) {
  if (typeof p !== 'string') return;
  const path = resolve(p);
  for (const q of [path, dirname(path)]) {
    for (const k of held.paths.get(q) ?? []) held.disk.delete(k);
    held.paths.delete(q);
  }
}
// File read `key` (any JSON value naming it): while reads are held, read() once and kept for every
// build until staleReads or freshFiles, so a build on a key press reads no file a build since the
// last reread read. Outside held reads read() runs every time.
export function heldFile(key, read) {
  if (!held) return read();
  const k = JSON.stringify(key);
  if (!held.files.has(k)) held.files.set(k, read());
  return held.files.get(k);
}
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
// Each path a build has read through the index since it was last emptied, or null with nothing held.
export const heldPaths = () => (held ? held.paths.keys() : null);

// Slow read `key`: outside held reads, run() as remember runs it; inside, the held answer (`pending`
// before the first), with start() (a promise of the answer) begun on the next turn when none is out and
// the answer is missing or stale. A start that throws lands as `pending`.
export function heldRead(key, run, start, pending = PENDING) {
  if (!held) return remember(key, run);
  const k = JSON.stringify(key);
  held.asked.delete(k);
  held.asked.add(k);
  asking?.add(k);
  return remember(key, () => {
    const a = held.answers.get(k);
    if ((!a || a.gen < held.gen) && !held.out.has(k)) begin(k, start, pending);
    return a ? a.value : pending;
  });
}
// start() runs on the turn after the build that asked, never inside it: a build starts no process, and a
// frame it draws is written before any read it asked for begins.
function begin(k, start, pending) {
  const h = held, gen = h.gen;
  const p = new Promise((res) => { setImmediate(res); }).then(start).catch(() => pending).then((value) => {
    if (held !== h) return;
    // A stale read that lands with the answer it already held keeps that answer, and lands unchanged,
    // unless a reread since it began left it stale: then the build it brings asks for it again.
    const was = h.answers.get(k);
    const same = !!was && isDeepStrictEqual(was.value, value);
    h.answers.set(k, { value: same ? was.value : value, gen });
    h.out.delete(k);
    h.landed(k, !same || gen < h.gen);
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
// While reads are held it is the held answer, read again in the background (heldRead). A git question
// about fixed commits that git has answered before, in any desk process, is answered from git-answers.mjs.
export const runOnce = (bin, args = [], { env = null } = {}) => {
  const fixed = bin === 'git' && !env;
  const known = fixed ? keptAnswer(args) : null;
  if (known) return known;
  const keep = (r) => { if (fixed) keepAnswer(args, r); return r; };
  return heldRead([bin, args, env],
    () => keep(spawnSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env: { ...process.env, ...env } } : {}) })),
    () => spawnAsync(bin, args, { env: env ? { ...process.env, ...env } : process.env }).then(keep));
};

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

// build(), while reads are held, built again once the reads it asked for have landed, until each has an
// answer or `rounds` builds have run, waiting only on its own reads: -> { value, complete }, complete
// false where one was still unanswered, so the value rests on a read not made. Outside held reads,
// build() once, complete.
export async function settleRead(build, { rounds = 4 } = {}) {
  for (let i = 1; ; i++) {
    const h = held, mine = new Set();
    asking = mine;
    let value;
    try { value = newBuild(build); } finally { asking = null; }
    if (!h) return { value, complete: true };
    if (held !== h) return { value, complete: false };
    if ([...mine].every((k) => h.answers.has(k))) return { value, complete: true };
    if (i >= rounds) return { value, complete: false };
    await Promise.allSettled([...mine].map((k) => h.out.get(k)).filter(Boolean));
  }
}

// stdout trimmed, or null when the command could not start or exited non-zero.
export const outOrNull = (r) => (r.error || r.status !== 0 ? null : String(r.stdout ?? '').trim());
