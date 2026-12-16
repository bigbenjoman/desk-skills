// Runs one export of a module in a worker thread, so its synchronous reads (desk-q-model's loadRepos:
// child processes, directory walks, file reads) never hold desk-ui's event loop while they run.
// offThread(module, name) gives call(...args), a promise of the export's result; the arguments and the
// result cross by structured clone, so neither may hold a function. One worker per runner, started on
// the first call and again after one dies; its calls run one at a time, in the order made. The worker
// holds the process open only while a call is out. Each call carries this thread's environment, so the
// export reads with what the caller's would in-process.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

export function offThread(module, name) {
  let worker = null, next = 0;
  const pending = new Map(); // id -> { resolve, reject }
  const fail = (w, e) => {
    if (worker !== w) return;
    worker = null;
    for (const p of pending.values()) p.reject(e);
    pending.clear();
  };
  function start() {
    const w = new Worker(new URL(import.meta.url), { workerData: { deskOffThread: { module: String(module), name } } });
    w.unref();
    w.on('message', ({ id, value, error }) => {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (!pending.size) w.unref();
      if (error) p.reject(Object.assign(new Error(error.message), { stack: error.stack }));
      else p.resolve(value);
    });
    w.on('error', (e) => fail(w, e));
    w.on('exit', (code) => fail(w, new Error(`${name}: its worker thread exited ${code}`)));
    return w;
  }
  const call = (...args) => new Promise((resolve, reject) => {
    worker ??= start();
    const id = ++next;
    pending.set(id, { resolve, reject });
    worker.ref();
    worker.postMessage({ id, args, env: { ...process.env } });
  });
  // Ends the worker; a call out is refused, and the next call starts a new one.
  call.stop = () => { const w = worker; if (w) { fail(w, new Error(`${name}: stopped`)); void w.terminate(); } };
  return call;
}

// The worker: each call in turn, with the caller's environment in place first.
if (!isMainThread && workerData?.deskOffThread) {
  const { module, name } = workerData.deskOffThread;
  let fn = null, turn = Promise.resolve();
  const one = async ({ id, args, env }) => {
    for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
    Object.assign(process.env, env);
    try {
      fn ??= (await import(module))[name];
      if (typeof fn !== 'function') throw new Error(`${module} exports no function ${name}`);
      const value = await fn(...args);
      parentPort.postMessage({ id, value });
    } catch (e) { parentPort.postMessage({ id, error: { message: e?.message ?? String(e), stack: e?.stack } }); }
  };
  parentPort.on('message', (m) => { turn = turn.then(() => one(m)); });
}
