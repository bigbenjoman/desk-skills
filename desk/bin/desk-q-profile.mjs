// A build of a desk-q view under V8's CPU profiler: how long it took, and its slowest functions by
// their own time and by their time with every call they made. `desk-q --profile <view>` prints it;
// the build timing suite names the slowest function of a build over its budget from it.
import { Session } from 'node:inspector/promises';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

// What the profiler names that is no function of desk's: waiting (idle), V8's own work and GC.
const NOT_CODE = new Set(['(idle)', '(program)', '(garbage collector)', '(root)']);
const HERE = fileURLToPath(new URL('.', import.meta.url));

// fn()'s result, its wall time in ms, the ms it spent idle (waiting on reads), and every function the
// profile saw: { name, at, self, total } in ms, slowest by own time first.
export async function profileOf(fn, { intervalUs = 200 } = {}) {
  const s = new Session();
  s.connect();
  try {
    await s.post('Profiler.enable');
    await s.post('Profiler.setSamplingInterval', { interval: intervalUs });
    await s.post('Profiler.start');
    const t0 = performance.now();
    let value, error = null;
    try { value = await fn(); } catch (e) { error = e; }
    const ms = performance.now() - t0;
    const { profile } = await s.post('Profiler.stop');
    if (error) throw error;
    return { value, ms, ...functionsOf(profile) };
  } finally { s.disconnect(); }
}

// A V8 CPU profile's samples summed by function: own time, and time with what it called, each sample
// counted once for a function however deep it recurs.
export function functionsOf(profile) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const keyOf = (n) => { const f = n.callFrame; return `${f.functionName || '(anonymous)'}\t${f.url}\t${f.lineNumber}`; };
  const fns = new Map();
  const fnOf = (n) => {
    const k = keyOf(n);
    if (!fns.has(k)) {
      const f = n.callFrame;
      const file = f.url.startsWith('file:') ? fileURLToPath(f.url) : f.url;
      fns.set(k, { name: f.functionName || '(anonymous)', at: file ? `${file.startsWith(HERE) ? relative(HERE, file) : file}:${f.lineNumber + 1}` : '', self: 0, total: 0 });
    }
    return fns.get(k);
  };
  let idle = 0;
  profile.samples.forEach((id, i) => {
    const ms = (profile.timeDeltas[i] ?? 0) / 1000;
    let n = nodes.get(id);
    if (!n) return;
    if (n.callFrame.functionName === '(idle)') { idle += ms; return; }
    fnOf(n).self += ms;
    const seen = new Set();
    for (; n; n = nodes.get(parent.get(n.id))) {
      const f = fnOf(n);
      if (!seen.has(f)) { seen.add(f); f.total += ms; }
    }
  });
  const functions = [...fns.values()].filter((f) => !NOT_CODE.has(f.name)).sort((a, b) => b.self - a.self || b.total - a.total);
  return { idle, functions };
}

// The profile as lines: the build's time, then the `top` slowest functions by own time.
export function profileLines(label, p, { top = 15 } = {}) {
  const ms = (n) => String(Math.round(n)).padStart(7);
  return [`${label}: ${Math.round(p.ms)} ms, ${Math.round(p.idle)} ms of it waiting on reads`,
    `${'own ms'.padStart(7)}  ${'with calls'.padStart(10)}  function`,
    ...p.functions.slice(0, top).map((f) => `${ms(f.self)}  ${ms(f.total).padStart(10)}  ${f.name}  ${f.at}`)];
}
