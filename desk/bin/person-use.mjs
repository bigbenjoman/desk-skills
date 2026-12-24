// The person is using this computer: while the keyboard or mouse has had input within person-idle-min
// minutes, the pass lowers the local cap by the workers the person's measured use leaves no room for,
// never under a floor (for local-only tickets; useCap), and sends cloud-able tickets only to the cloud.
// Running workers are never stopped. Input idle for longer turns the mode off at
// once. Only where no idle time can be read does the fallback decide: processes that are not desk's
// holding more memory or CPU than the machine profile says this computer holds with nobody at it, the
// cap coming back once that has stayed under the threshold for a set time.
//
// What counts as desk's: a worker's process tree (spawn-worker.sh runs each session under a shell named
// `desk-worker`), with its dev servers and test runs; any process whose command names desk's own bin
// directory or a worktrees directory; and the process asking, with its ancestors and descendants.
// Everything else is the person's, or the computer's own: the baseline rows are what that second part
// holds with nobody at it.
//
// The rows (machine profile Sizing, set with `desk-env machine set`; machine.mjs checks each):
//   person-use           on | off                          off when unset: a machine opts in
//   person-idle-min      minutes since input that is use   5
//   person-baseline-gb   GB others hold at rest           15% of memory-gb (2 where unknown)
//   person-baseline-cpu  cores others keep busy at rest    5% of cpu-cores, at least 0.5
//                        (`desk-env machine calibrate` measures both baseline rows instead)
//   person-use-gb        GB over the baseline that is use  10% of memory-gb, at least 2
//   person-use-cpu       cores over the baseline that is use  25% of cpu-cores, at least 1
//   person-use-floor     the least local cap while in use  half autopilot-concurrency's cap, at least 1
//   person-use-calm-min  minutes under it before the cap returns  10
//   person-use-max-h     hours on before the cap returns anyway   2
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { concurrencyLimits } from './desk-env.mjs';
import { RULES } from './machine.mjs';
import { parsePs as parsePsRows, psRows } from './ps-rows.mjs';
import { quantile } from './quantile.mjs';
import { windowsPath } from './wsl-tools.mjs';

const num = (v) => (v == null || String(v).trim() === '' ? NaN : Number(String(v).trim()));
const round1 = (n) => Math.round(n * 10) / 10;

// The rows through `get(key)` (a profile value or null), each with its default where unset:
// -> { on, idleMin, baselineGb, baselineCpu, overGb, overCpu, floor, calmMin, maxH, problems }. A row set but
// unreadable reads as its default and is a problem naming it. The mode is on only where `person-use`
// is exactly `on`; while it is off the other rows still read as values, but only that row's problem
// is reported, since nothing acts on the rest.
export function personUseRows(get) {
  const raw = get('person-use');
  const mode = raw == null ? 'off' : String(raw).trim();
  const modeProblems = ['on', 'off', ''].includes(mode) ? [] : [`\`person-use\` is "${mode}": want on or off; read as off`];
  const problems = [...modeProblems];
  const memGb = num(get('memory-gb'));
  const cores = num(get('cpu-cores'));
  const workerCap = get('autopilot-concurrency') ? concurrencyLimits(get('autopilot-concurrency')).cap : NaN;
  const defaults = {
    'person-idle-min': 5,
    'person-baseline-gb': Number.isFinite(memGb) ? round1(memGb * 0.15) : 2,
    'person-baseline-cpu': Number.isFinite(cores) ? Math.max(0.5, round1(cores * 0.05)) : 0.5,
    'person-use-gb': Number.isFinite(memGb) ? Math.max(2, round1(memGb * 0.1)) : 2,
    'person-use-cpu': Number.isFinite(cores) ? Math.max(1, round1(cores * 0.25)) : 1,
    'person-use-floor': Number.isFinite(workerCap) ? Math.max(1, Math.floor(workerCap / 2)) : 1,
    'person-use-calm-min': 10,
    'person-use-max-h': 2,
  };
  const ok = { 'person-idle-min': (n) => n > 0, 'person-use-floor': (n) => Number.isInteger(n) && n >= 0, 'person-use-gb': (n) => n > 0, 'person-use-cpu': (n) => n > 0, 'person-use-max-h': (n) => n > 0 };
  const v = {};
  for (const [k, d] of Object.entries(defaults)) {
    const raw = get(k);
    if (raw == null || String(raw).trim() === '') { v[k] = d; continue; }
    const n = num(raw);
    if (Number.isFinite(n) && n >= 0 && (ok[k] ?? (() => true))(n)) v[k] = n;
    else { v[k] = d; problems.push(`\`${k}\` is "${raw}": read as ${d}`); }
  }
  const on = mode === 'on';
  return {
    on, idleMin: v['person-idle-min'], baselineGb: v['person-baseline-gb'], baselineCpu: v['person-baseline-cpu'], overGb: v['person-use-gb'],
    overCpu: v['person-use-cpu'], floor: v['person-use-floor'], calmMin: v['person-use-calm-min'], maxH: v['person-use-max-h'], problems: on ? problems : modeProblems,
  };
}

// The `ps` columns read, through ps-rows.mjs (desk's one ps call).
const COLUMNS = 'pid=,ppid=,rss=,pcpu=,args=';
const procsOf = (rows) => rows.map((r) => ({ pid: r.pid, ppid: r.ppid, kb: r.rss, cpu: Number(r.pcpu) || 0, cmd: r.args }));
// `ps -ww -axo pid=,ppid=,rss=,pcpu=,args=` output (or its fixture) -> [{ pid, ppid, kb, cpu, cmd }].
export const parsePs = (text) => procsOf(parsePsRows(String(text ?? ''), COLUMNS));

// The shell spawn-worker.sh runs a worker's session under.
const WORKER = /(^|[\s/])desk-worker(\s|$)/;
// The GB each running worker's process tree holds, one figure a tree, two decimals.
export function workerTrees(procs) {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const kb = new Map(procs.filter((p) => WORKER.test(p.cmd)).map((p) => [p.pid, 0]));
  for (const p of procs) {
    // The topmost worker shell above it, so a worker's own child naming one is not a second tree.
    let root = null;
    for (let x = p, n = 0; x && n < 64; x = byPid.get(x.ppid), n += 1) if (kb.has(x.pid)) root = x.pid;
    if (root != null) kb.set(root, kb.get(root) + p.kb);
  }
  return [...kb.values()].filter((n) => n > 0).map((n) => Math.round(n / 1024 / 1024 * 100) / 100);
}

// What processes other than desk's hold: -> { gb, cpu, procs } (cpu in cores, procs counted).
// `marks` are substrings that make a process desk's (desk's bin directory, the worktrees directories);
// `self` the pid asking, whose ancestors and descendants are desk's too.
export function othersHold(procs, { marks = [], self = null } = {}) {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const kids = new Map();
  for (const p of procs) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(p.pid); }
  const desk = new Set();
  const mark = (pid) => {
    const stack = [pid];
    while (stack.length) {
      const q = stack.pop();
      if (desk.has(q)) continue;
      desk.add(q);
      stack.push(...(kids.get(q) ?? []));
    }
  };
  const marked = marks.filter(Boolean);
  for (const p of procs) if (WORKER.test(p.cmd) || marked.some((m) => p.cmd.includes(m))) mark(p.pid);
  if (self != null) {
    mark(self);
    for (let p = byPid.get(self), n = 0; p && n < 64; p = byPid.get(p.ppid), n += 1) desk.add(p.pid);
  }
  let kb = 0; let cpu = 0; let n = 0;
  for (const p of procs) {
    if (desk.has(p.pid) || p.pid <= 1) continue;
    kb += p.kb; cpu += p.cpu; n += 1;
  }
  return { gb: round1(kb / 1024 / 1024), cpu: round1(cpu / 100), procs: n };
}

// This computer's processes, from `ps`, or from the file AUTOPILOT_PERSON_USE_PS names (a fixture).
// -> procs, or null where ps could not be run.
export function readProcs(env = process.env) {
  try {
    return env.AUTOPILOT_PERSON_USE_PS ? parsePs(readFileSync(env.AUTOPILOT_PERSON_USE_PS, 'utf8')) : procsOf(psRows(COLUMNS));
  } catch { return null; }
}

// ---- input idle time ----------------------------------------------------------------------------
// Seconds since the last keyboard or mouse input, from each OS's own reading:
//   ioreg       macOS `ioreg -c IOHIDSystem`: "HIDIdleTime" = <ns>, the least where several show
//   windows     GetLastInputInfo through PowerShell (WINDOWS_IDLE below): <ms>
//   xprintidle  Linux under X: <ms>
//   logind      Linux `loginctl show-user`: IdleHint=no is input now; yes with IdleSinceHint=<µs since
//               the epoch> is idle since then
// -> seconds, or null where the text holds no reading. `now` (ms) is for logind's timestamp.
export function parseIdle(kind, text, now = Date.now()) {
  const s = String(text ?? '');
  if (kind === 'ioreg') {
    const ns = [...s.matchAll(/"HIDIdleTime"\s*=\s*(\d+)/g)].map((m) => Number(m[1]));
    return ns.length ? Math.min(...ns) / 1e9 : null;
  }
  if (kind === 'windows' || kind === 'xprintidle') return /^\s*\d+\s*$/.test(s) ? Number(s.trim()) / 1000 : null;
  if (kind === 'logind') {
    const prop = (k) => new RegExp(`^${k}=(.*)$`, 'm').exec(s)?.[1].trim();
    const hint = prop('IdleHint');
    if (hint === 'no') return 0;
    const since = Number(prop('IdleSinceHint'));
    return hint === 'yes' && since > 0 ? Math.max(0, (now - since / 1000) / 1000) : null;
  }
  return null;
}

// GetLastInputInfo's age in ms, or nothing where Windows will not say. Sent as -EncodedCommand, so
// its quotes reach PowerShell intact, through WSL's interop too.
const WINDOWS_IDLE = 'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class DeskIdle { '
  + '[StructLayout(LayoutKind.Sequential)] struct L { public uint cbSize; public uint dwTime; } '
  + '[DllImport("user32.dll")] static extern bool GetLastInputInfo(ref L l); '
  + 'public static string Ms() { L l = new L(); l.cbSize = (uint)Marshal.SizeOf(l); '
  + 'return GetLastInputInfo(ref l) ? unchecked((uint)Environment.TickCount - l.dwTime).ToString() : ""; } }\'; [DeskIdle]::Ms()';
const powershell = (bin) => [bin, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_IDLE, 'utf16le').toString('base64')], 'windows'];

// The readings to try on this OS, in order: [command, args, kind]. Under WSL the keyboard is
// Windows', so Windows is asked.
export function idleSources({ platform = process.platform, wsl = false, uid = process.getuid?.() } = {}) {
  if (platform === 'darwin') return [['ioreg', ['-c', 'IOHIDSystem'], 'ioreg']];
  if (platform === 'win32') return [powershell('powershell')];
  if (platform !== 'linux') return [];
  if (wsl) return [powershell(windowsPath('powershell.exe') ?? 'powershell.exe')];
  return [['xprintidle', [], 'xprintidle'], ['loginctl', ['show-user', String(uid), '-p', 'IdleHint', '-p', 'IdleSinceHint'], 'logind']];
}

const runTool = (cmd, args) => {
  // ioreg prints the registry's whole tree around the match.
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 10_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.error || r.status !== 0 ? null : r.stdout;
};

// This computer's input idle time, from the first source that gives a reading, or from the file
// AUTOPILOT_PERSON_IDLE names (a fixture: seconds, or anything else for no reading).
// -> { s, kind }, or null where none can be read. `run` gives (command, args) -> stdout or null; `wsl`
// is desk-env's isWSL answer.
export function readIdle(env = process.env, { platform = process.platform, run = runTool, now = Date.now(), wsl = false } = {}) {
  if (env.AUTOPILOT_PERSON_IDLE) {
    let text = '';
    try { text = readFileSync(env.AUTOPILOT_PERSON_IDLE, 'utf8').trim(); } catch { /* no reading */ }
    return /^\d+(\.\d+)?$/.test(text) ? { s: Number(text), kind: 'fixture' } : null;
  }
  for (const [cmd, args, kind] of idleSources({ platform, wsl })) {
    let out = null;
    try { out = run(cmd, args); } catch { out = null; }
    const s = out == null ? null : parseIdle(kind, out, now);
    if (s != null) return { s, kind };
  }
  return null;
}

// "40 s" under a minute, whole minutes after.
const ago = (s) => (s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min`);

// Whether a reading is over the threshold: -> { over, why }.
export function overThreshold(held, rows) {
  const gbOver = held.gb - rows.baselineGb;
  const cpuOver = held.cpu - rows.baselineCpu;
  const why = [];
  if (gbOver > rows.overGb) why.push(`other processes hold ${held.gb} GB, ${round1(gbOver)} over the ${rows.baselineGb} GB baseline (person-use-gb ${rows.overGb})`);
  if (cpuOver > rows.overCpu) why.push(`other processes keep ${held.cpu} cores busy, ${round1(cpuOver)} over the ${rows.baselineCpu} baseline (person-use-cpu ${rows.overCpu})`);
  return { over: why.length > 0, why: why.join('; ') };
}

// What the fallback's reasons start with, so the line says memory and CPU decided.
const FALLBACK = 'no input idle time on this computer, so memory and CPU decide';

// The mode after this reading. `prev` is the batch's stored person_use ({ on, since, calm_since } or
// null), `now` an ISO string. `idleS` is the input idle time in seconds: where it is read, it alone
// decides, on while under person-idle-min and off at once past it. Where it is null, `held` decides
// (null where it could not be taken either: the mode stays as it was): on at once while over the
// threshold, off only once under it since calm_since for calmMin minutes. On for longer than maxH hours,
// the mode stays on, counting from `since`, but is `lifted`: the cap returns until the mode goes off.
// -> { on, since, calm_since, gb, cpu, why, lifted }
export function nextMode(prev, held, rows, now, idleS = null) {
  const m = readMode(prev, held, rows, now, idleS);
  // A lift lasts the episode: raising person-use-max-h after it does not bring the floor back.
  const kept = prev?.lifted === true && m.on === true && m.since === prev.since;
  return { ...m, lifted: kept || (m.on === true && m.since != null && Date.parse(now) - Date.parse(m.since) > rows.maxH * 3_600_000) };
}

// What a mode from nextMode holds: `floor` is the local cap held at person-use-floor, which a lift lets
// go; `inUse` is the person still using the computer, which a lift does not change, so worker-cap-adjust
// still never raises the cap during the episode.
export const modeHolds = (m) => ({ floor: m?.on === true && !m.lifted, inUse: m?.on === true });

function readMode(prev, held, rows, now, idleS) {
  const was = prev?.on === true;
  const base = { gb: held?.gb ?? null, cpu: held?.cpu ?? null };
  if (!rows.on) return { on: false, since: null, calm_since: null, ...base, why: 'person-use is off' };
  if (idleS != null) {
    if (idleS < rows.idleMin * 60) return { on: true, since: was ? prev.since : now, calm_since: null, ...base, why: `keyboard or mouse input ${ago(idleS)} ago, within person-idle-min ${rows.idleMin}` };
    return { on: false, since: null, calm_since: null, ...base, why: `no keyboard or mouse input for ${ago(idleS)}, past person-idle-min ${rows.idleMin}` };
  }
  if (!held) return { ...(prev ?? { on: false, since: null, calm_since: null }), why: `${FALLBACK}, and this computer's processes could not be read` };
  const { over, why } = overThreshold(held, rows);
  if (over) return { on: true, since: was ? prev.since : now, calm_since: null, ...base, why: `${FALLBACK}: ${why}` };
  if (!was) return { on: false, since: null, calm_since: null, ...base, why: `${FALLBACK}: under the threshold` };
  const calm = prev.calm_since ?? now;
  if (Date.parse(now) - Date.parse(calm) >= rows.calmMin * 60_000) return { on: false, since: null, calm_since: null, ...base, why: `${FALLBACK}: under the threshold for ${rows.calmMin} min` };
  return { on: true, since: prev.since, calm_since: calm, ...base, why: `${FALLBACK}: under the threshold since ${calm}; the cap returns after ${rows.calmMin} min of that` };
}

// The local cap while the mode holds it: the workers this computer still fits beside the person's use
// (`fit`), never under person-use-floor. Each worker counts RULES.workerHeavyGB against the memory
// ceiling, memory-gb less person-baseline-gb, beside the GB `held` over the baseline; and the worker
// cap `workerCap` shares the cores over person-baseline-cpu, less the cores `held` keeps busy over it.
// A part whose row is unset decides nothing; with neither, or no reading, `fit` is null and the floor
// alone holds. -> { fit, cap, why } (`why` the figures, or null with no fit)
export function useCap(rows, { workerCap, memGb, cores, held }) {
  const parts = [];
  if (held && Number.isInteger(workerCap) && workerCap > 0) {
    const overGb = Math.max(0, held.gb - rows.baselineGb);
    const overCpu = Math.max(0, held.cpu - rows.baselineCpu);
    if (Number.isFinite(memGb)) {
      const n = Math.floor((memGb - rows.baselineGb - overGb) / RULES.workerHeavyGB);
      parts.push({ n, why: `${round1(overGb)} GB of use and ${RULES.workerHeavyGB} GB a worker under the ${round1(memGb - rows.baselineGb)} GB ceiling` });
    }
    const spare = Number.isFinite(cores) ? cores - rows.baselineCpu : NaN;
    if (spare > 0) parts.push({ n: Math.floor(workerCap * (spare - overCpu) / spare), why: `${round1(overCpu)} of ${round1(spare)} cores in use` });
  }
  if (!parts.length) return { fit: null, cap: rows.floor, why: null };
  const fit = Math.max(0, Math.min(workerCap, ...parts.map((p) => p.n)));
  return { fit, cap: Math.max(rows.floor, fit), why: `this computer fits ${fit} of its ${workerCap} worker(s) beside your use (${parts.map((p) => p.why).join(', ')}), never under person-use-floor ${rows.floor}` };
}

// The cap desk-q shows for a stored mode `m`: what the pass applies now, so a person-use-floor set since
// the pass wrote `m` shows at once. `get` as personUseRows takes it.
export const storedCap = (m, get) => Math.max(personUseRows(get).floor, Number.isInteger(m?.fit) ? m.fit : 0);

// The line desk-q and the pass show while the mode is on: "cloud first" only where `cloud` says
// cloud-able tickets are waiting, as with none the mode sends nothing to the cloud.
export const modeLine = (floor, { cloud = false } = {}) => `you're using this computer: local cap ${floor}${cloud ? ', cloud first' : ''}`;
// What the person runs to turn the mode off on this computer.
export const PERSON_OFF = 'desk-env machine set person-use=off';

// ---- measuring the baseline -------------------------------------------------------------------
// `desk-env machine calibrate`: what processes other than desk's hold, read every `everyS` seconds for
// `minutes` with no keyboard or mouse input, and the baseline rows set to the median of the readings
// plus a margin of `marginPct` of it, at least `minGb` GB and `minCpu` cores.
export const CALIBRATE = Object.freeze({ minutes: 5, everyS: 10, marginPct: 10, minGb: 0.5, minCpu: 0.25 });

const median = (xs) => quantile(xs, 0.5);

// Readings [{ gb, cpu }] -> { gb, cpu, medianGb, medianCpu, marginGb, marginCpu, n }, or null for none.
export function baselineOf(readings, { marginPct = CALIBRATE.marginPct, minGb = CALIBRATE.minGb, minCpu = CALIBRATE.minCpu } = {}) {
  if (!readings.length) return null;
  const medianGb = round1(median(readings.map((r) => r.gb)));
  const medianCpu = round1(median(readings.map((r) => r.cpu)));
  const marginGb = round1(Math.max(minGb, medianGb * marginPct / 100));
  const marginCpu = Math.round(Math.max(minCpu, medianCpu * marginPct / 100) * 100) / 100;
  return { gb: round1(medianGb + marginGb), cpu: round1(medianCpu + marginCpu), medianGb, medianCpu, marginGb, marginCpu, n: readings.length };
}

// Input seen this much after the last one known counts as new input, not a reading's own jitter.
const INPUT_SLACK_MS = 2000;

// Samples until `minutes` pass with no input, starting again, and saying so, whenever input is seen.
// `idle()` gives seconds since input or null, `held()` { gb, cpu } or null where processes could not be
// read, `sleep(ms)` waits, `now()` is ms and `say(line)` prints.
// -> { ok: true, readings, restarts } | { ok: false, why }
export async function sampleBaseline({ idle, held, sleep, now = Date.now, say = () => {}, minutes = CALIBRATE.minutes, everyS = CALIBRATE.everyS }) {
  const first = idle();
  if (first == null) return { ok: false, why: 'cannot tell idle time on this computer (no keyboard or mouse reading), so it cannot tell a reading with nobody at it' };
  let lastInput = now() - first * 1000;
  let start = now();
  let readings = [];
  let restarts = 0;
  say(`sampling for ${minutes} min, one reading every ${everyS} s: leave the keyboard and mouse alone until it ends`);
  for (;;) {
    const r = held();
    if (r) readings.push({ gb: r.gb, cpu: r.cpu });
    if (now() - start >= minutes * 60_000) break;
    await sleep(everyS * 1000);
    const s = idle();
    if (s == null) return { ok: false, why: 'idle time stopped reading part way, so it cannot tell whether the readings had nobody at the computer' };
    const input = now() - s * 1000;
    if (input > lastInput + INPUT_SLACK_MS) {
      lastInput = input;
      readings = [];
      start = now();
      restarts += 1;
      say(`keyboard or mouse input seen: sampling restarts, ${minutes} min from now`);
    }
  }
  if (!readings.length) return { ok: false, why: 'this computer\'s processes could not be read' };
  return { ok: true, readings, restarts };
}

// The pass's line where person-use is on and a baseline row is unset, so the baseline is the formula
// personUseRows defaults to; null otherwise. `get` as personUseRows takes it.
export function baselineFormulaLine(get) {
  const rows = personUseRows(get);
  if (!rows.on) return null;
  const unset = ['person-baseline-gb', 'person-baseline-cpu'].filter((k) => get(k) == null || String(get(k)).trim() === '');
  if (!unset.length) return null;
  return `person in use: ${unset.join(' and ')} ${unset.length === 1 ? 'is' : 'are'} unset, so the baseline (${rows.baselineGb} GB, ${rows.baselineCpu} cores) is a formula from this computer's memory and cores, not measured: desk-env machine calibrate measures it`;
}
