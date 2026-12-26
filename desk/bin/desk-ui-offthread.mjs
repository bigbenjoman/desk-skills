// Runs one export of a module in a worker thread, so its synchronous reads (desk-q-model's loadRepos:
// child processes, directory walks, file reads) never hold desk-ui's event loop while they run.
// offThread(module, name) gives call(...args), a promise of the export's result; the arguments and the
// result cross by structured clone, so neither may hold a function. One worker per runner, started on
// the first call and again after one dies; its calls run one at a time, in the order made. The worker
// holds the process open only while a call is out. Each call carries this thread's environment, so the
// export reads with what the caller's would in-process. A process that ends while a call is out waits for
// it, up to EXIT_WAIT_MS: V8 aborts the process when a thread is ended while its modules are loading.
// Left alone, V8 lets a thread's heap fill with garbage up to gigabytes, so a thread collects it after a call
// once there is much of it, and says what is left. One holding over half its cap (`heapMb`) is replaced by one
// with twice the cap, so a reader whose state grows never nears it: past it a call rejects, or, on one very
// large allocation, V8 aborts the whole process. With `idleMs`, a thread with no call for that long is closed,
// and the next call starts another.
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
const HEAP_MB = 1024;
const MAX_HEAP_MB = 4096;
const YOUNG_MB = 24;
const MB = 1024 * 1024;
// How much garbage a thread may hold after a call before it is collected.
const GARBAGE_MB = 48;

// One runner: `open()` starts the thread or process, `post(host, message)` sends it a call, and
// `settle(p, reply)` resolves or rejects the call's promise from its reply. One left idle for `idleMs`, or
// marked `outgrown`, is ended once no call is out.
function runner(name, what, open, post, settle, idleMs = null) {
  let host = null, next = 0, idle = null;
  const pending = new Map(); // id -> { resolve, reject }
  const fail = (h, e) => {
    if (host !== h) return;
    host = null;
    for (const p of pending.values()) p.reject(e);
    pending.clear();
  };
  const rest = (h) => {
    if (host !== h || pending.size) return;
    clearTimeout(idle);
    const end = () => { if (host === h) { host = null; h.terminate(); } };
    if (h.outgrown) end();
    else if (idleMs != null) idle = setTimeout(end, idleMs).unref();
  };
  function start() {
    const h = open();
    h.unref();
    h.on('outgrown', () => rest(h));
    h.on('message', (reply) => {
      const p = pending.get(reply.id);
      if (!p) return;
      pending.delete(reply.id);
      if (!pending.size) h.unref();
      rest(h);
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

const EXIT_WAIT_MS = 5000;
const callsOut = new Set(); // each live thread's count of calls out, shared with it
function awaitThreads() {
  const end = Date.now() + EXIT_WAIT_MS;
  for (const out of callsOut) {
    for (let n = Atomics.load(out, 0); n > 0 && Date.now() < end; n = Atomics.load(out, 0)) Atomics.wait(out, 0, n, end - Date.now());
  }
}

export function offThread(module, name, { heapMb = HEAP_MB, idleMs = null } = {}) {
  let cap = heapMb;
  return runner(name, 'worker thread',
    () => {
      const out = new Int32Array(new SharedArrayBuffer(4));
      const w = new Worker(new URL(import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: cap, maxYoungGenerationSizeMb: YOUNG_MB }, workerData: { deskOffThread: { module: String(module), name, out } } });
      const grow = (why) => { cap = Math.min(cap * 2, MAX_HEAP_MB); console.error(`${name}: its worker thread ${why}; the next has ${cap} MB`); };
      w.on('error', (e) => { if (e?.code === 'ERR_WORKER_OUT_OF_MEMORY') grow('ran out of memory'); });
      w.on('message', ({ live }) => {
        if (!(live > cap * MB / 2) || w.outgrown || cap >= MAX_HEAP_MB) return;
        grow(`holds ${Math.round(live / MB)} MB`);
        w.outgrown = true;
        w.emit('outgrown');
      });
      if (!callsOut.size) process.on('exit', awaitThreads);
      callsOut.add(out);
      w.on('exit', () => { callsOut.delete(out); if (!callsOut.size) process.off('exit', awaitThreads); });
      return Object.assign(w, { out });
    },
    (w, m) => { w.postMessage(m); Atomics.add(w.out, 0, 1); },
    (p, reply) => (reply.error ? p.reject(errorOf(reply)) : p.resolve(reply.value)), idleMs);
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
function serve(module, name, listen, post, after = () => {}) {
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
    after();
  };
  listen((m) => { turn = turn.then(() => one(m)); });
}
// Run after each of a thread's calls: collects its garbage once there is over GARBAGE_MB of it, and posts
// { live }, the bytes left.
function collector(post) {
  let gc = null, live = 0;
  return () => {
    if (getHeapStatistics().used_heap_size - live < GARBAGE_MB * MB) return;
    if (!gc) { setFlagsFromString('--expose-gc'); gc = runInNewContext('gc'); }
    gc();
    live = getHeapStatistics().used_heap_size;
    post({ live });
  };
}
if (!isMainThread && workerData?.deskOffThread) {
  const { module, name, out } = workerData.deskOffThread;
  serve(module, name, (fn) => parentPort.on('message', fn), (m) => { parentPort.postMessage(m); Atomics.sub(out, 0, 1); Atomics.notify(out, 0); }, collector((m) => parentPort.postMessage(m)));
} else if (isMainThread && process.send && process.argv[2] === CHILD_ARG) {
  serve(process.argv[3], process.argv[4], (fn) => process.on('message', fn), (m) => process.send(m));
  process.on('disconnect', () => process.exit(0));
}
