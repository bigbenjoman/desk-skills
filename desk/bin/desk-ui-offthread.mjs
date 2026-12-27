// Runs one export of a module in a worker thread, so its synchronous reads (desk-q-model's loadRepos:
// child processes, directory walks, file reads) never hold desk-ui's event loop while they run.
// offThread(module, name) gives call(...args), a promise of the export's result; the arguments and the
// result cross by structured clone, so neither may hold a function. One worker per runner, started on
// the first call and again after one dies; its calls run one at a time, in the order made. The worker
// holds the process open only while a call is out. Each call carries this thread's environment, so the
// export reads with what the caller's would in-process. A process that ends while a thread is
// in a call waits for that call, up to EXIT_WAIT_MS, and starts none still queued (settleThreads below).
// Left alone, V8 lets a heap fill with garbage up to gigabytes, so a thread collects its own after a call once
// there is much of it, and so does the main thread. A thread's heap has no cap of its own: past one, V8 can
// abort the whole process rather than fail the read. With `idleMs`, a thread with no call for that long is
// closed, and the next call starts another.
//
// offProcess(module, name) runs it the same way in a child process at the lowest OS priority (nice 19),
// which a thread cannot have. Its call resolves { value, cpu_ms }, and a call that throws rejects with
// an error carrying cpu_ms: what the call cost, the larger of the child's own CPU and the time the call
// took, as the git and ps the export starts are in no figure of the child's own. call.pid() is the
// child's pid while one runs, and call.stop() ends it.
import { fork } from 'node:child_process';
import { constants, setPriority } from 'node:os';
import { fileURLToPath } from 'node:url';
import { getHeapStatistics, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const CHILD_ARG = '--desk-off-process';
// How much garbage a heap may hold before it is collected. The main thread's is higher, as a collection there
// holds every request for as long as it takes.
const GARBAGE = (isMainThread ? 32 : 8) * 1024 * 1024;

// One runner: `open()` starts the thread or process, `post(host, message)` sends it a call, and
// `settle(p, reply)` resolves or rejects the call's promise from its reply. One left idle for `idleMs` is ended.
function runner(name, what, open, post, settle, idleMs = null) {
  let host = null, next = 0, idle = null;
  const pending = new Map(); // id -> { resolve, reject }
  const fail = (h, e) => {
    if (host !== h) return;
    host = null;
    for (const p of pending.values()) p.reject(e);
    pending.clear();
  };
  function start() {
    const h = open();
    h.unref();
    h.on('message', (reply) => {
      const p = pending.get(reply.id);
      if (!p) return;
      pending.delete(reply.id);
      if (!pending.size) {
        h.unref();
        if (idleMs != null) idle = setTimeout(() => { if (host === h) { host = null; h.terminate(); } }, idleMs).unref();
      }
      settle(p, reply);
    });
    h.on('error', (e) => fail(h, e));
    h.on('exit', (code) => fail(h, new Error(`${name}: its ${what} exited ${code}`)));
    return h;
  }
  const call = (...args) => new Promise((resolve, reject) => {
    clearTimeout(idle);
    host ??= start();
    const id = ++next;
    pending.set(id, { resolve, reject });
    host.ref();
    post(host, { id, args, env: { ...process.env } });
  });
  call.host = () => host;
  return call;
}

const errorOf = ({ error, cpu_ms }) => Object.assign(new Error(error.message), { stack: error.stack, cpu_ms });

// A thread stopped while it imports a module that depends on one with a top-level await aborts the whole
// process (a V8 bug: github.com/nodejs/node/issues/67550), and the read model's imports hold several. So
// an exit waits for the call each thread is in, up to EXIT_WAIT_MS, and no thread starts another.
const EXIT_WAIT_MS = 5000;
const BUSY = 0, EXITING = 1; // each thread's shared flags
const threads = new Set();
// What each live thread last said of its heap (it says so as it starts and after each call's collection), by worker.
const heaps = new Map();
const heapNow = () => { const h = getHeapStatistics(); return { used: h.used_heap_size, total: h.total_heap_size }; };
// The heaps this process holds, in bytes: { main: { used, total }, threads: [{ name, used, total }] }. A thread
// in a call shows its heap as that call began, and one still starting shows null.
export const heapSizes = () => ({ main: heapNow(), threads: [...heaps.values()] });
function settleThreads() {
  const until = Date.now() + EXIT_WAIT_MS;
  for (const flags of threads) Atomics.store(flags, EXITING, 1);
  for (const flags of threads) Atomics.wait(flags, BUSY, 1, Math.max(0, until - Date.now()));
}
function openThread(module, name, label) {
  const flags = new Int32Array(new SharedArrayBuffer(8));
  const w = new Worker(new URL(import.meta.url), { workerData: { deskOffThread: { module: String(module), name, flags } } });
  if (!threads.size) process.on('exit', settleThreads);
  threads.add(flags);
  heaps.set(w, { name: label, used: null, total: null });
  w.on('message', (m) => { if (m.heap && heaps.has(w)) heaps.set(w, { name: label, ...m.heap }); });
  w.on('exit', () => { heaps.delete(w); threads.delete(flags); if (!threads.size) process.off('exit', settleThreads); });
  return w;
}
// `one` as a thread runs it: marked busy throughout, and not run once the process is exiting.
const marked = (flags, one) => async (m) => {
  Atomics.store(flags, BUSY, 1);
  try { if (!Atomics.load(flags, EXITING)) await one(m); } finally { Atomics.store(flags, BUSY, 0); Atomics.notify(flags, BUSY); }
};

export function offThread(module, name, { idleMs = null, label = name } = {}) {
  return runner(name, 'worker thread',
    () => openThread(module, name, label),
    (w, m) => w.postMessage(m),
    (p, reply) => { if (reply.error) p.reject(errorOf(reply)); else p.resolve(reply.value); setImmediate(collect); }, idleMs);
}

export function offProcess(module, name) {
  const call = runner(name, 'child process',
    () => {
      const c = fork(fileURLToPath(import.meta.url), [CHILD_ARG, String(module), name], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'advanced' });
      try { setPriority(c.pid, constants.priority.PRIORITY_LOW); } catch (e) { console.error(`${name}: could not lower its child process's priority: ${e.message}`); }
      return c;
    },
    (c, m) => c.send(m),
    (p, reply) => (reply.error ? p.reject(errorOf(reply)) : p.resolve({ value: reply.value, cpu_ms: reply.cpu_ms })));
  call.pid = () => call.host()?.pid ?? null;
  call.stop = () => call.host()?.kill();
  return call;
}

// The worker or the child: each call in turn, with the caller's environment in place first.
function serve(module, name, listen, post, around = (run) => run) {
  let fn = null, turn = Promise.resolve();
  const one = async ({ id, args, env }) => {
    for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
    Object.assign(process.env, env);
    const began = Date.now(), from = process.cpuUsage();
    const cost = () => { const d = process.cpuUsage(from); return Math.max((d.user + d.system) / 1000, Date.now() - began); };
    try {
      fn ??= (await import(module))[name];
      if (typeof fn !== 'function') throw new Error(`${module} exports no function ${name}`);
      const value = await fn(...args);
      post({ id, value, cpu_ms: cost() });
    } catch (e) { post({ id, error: { message: e?.message ?? String(e), stack: e?.stack }, cpu_ms: cost() }); }
  };
  const run = around(one);
  listen((m) => { turn = turn.then(() => run(m)); });
}
// Collects this thread's garbage once there is over GARBAGE of it: run after each of a thread's calls, and on
// the main thread as each answer arrives, since every one leaves a copy of itself there, and by desk-ui
// before it samples its memory.
let gc = null, live = 0;
export function collect() {
  const used = getHeapStatistics().used_heap_size;
  live = Math.min(live, used); // V8 collected it itself since, and less was live
  if (used - live < GARBAGE) return;
  if (!gc) { setFlagsFromString('--expose-gc'); gc = runInNewContext('gc'); }
  gc();
  live = getHeapStatistics().used_heap_size;
}
if (!isMainThread && workerData?.deskOffThread) {
  const { module, name, flags } = workerData.deskOffThread;
  const say = () => parentPort.postMessage({ heap: heapNow() });
  say();
  serve(module, name, (fn) => parentPort.on('message', fn), (m) => parentPort.postMessage(m), (one) => marked(flags, async (m) => { await one(m); collect(); say(); }));
} else if (isMainThread && process.send && process.argv[2] === CHILD_ARG) {
  serve(process.argv[3], process.argv[4], (fn) => process.on('message', fn), (m) => process.send(m));
  process.on('disconnect', () => process.exit(0));
}
