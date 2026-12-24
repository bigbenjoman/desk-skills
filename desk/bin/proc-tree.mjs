#!/usr/bin/env node
// The per-worker process cap and the process-tree watchdog, so one worker's runaway cannot take the
// computer down.
//
// The cap: spawn-worker.sh starts every worker's wrapper under `ulimit -u` (`proc-tree.mjs cap`), which
// the worker and every descendant inherit. On macOS RLIMIT_NPROC counts every process the user runs,
// but only refuses a fork to a process that carries the limit, so at the cap a worker's forks fail
// while the person's own processes do not.
//
// The watchdog: each supervisor tick reads the process table once and measures each live local
// worker's tree from the pid its wrapper wrote ($STATE/workers/<key>.pid): every descendant of the
// wrapper, and every process still in its group. A tree over either threshold is ended with queue.mjs
// stop (SIGTERM to the tree, SIGKILL after its grace) and held as stopped, its park naming the counts
// and the top commands, which needs-you lists; the same goes to the worker's log and the supervisor log.
//
// Machine profile rows (desk-env machine set <row>=<n>), 0 turning each off:
//   worker-proc-cap        2500  ulimit -u for each worker, or the hard limit where that is lower;
//                                10000 on Linux, where the limit counts every thread, not only processes
//   worker-tree-max-procs  300   processes in one worker's tree before it is ended
//   worker-tree-max-gb     16    GB of RSS in one worker's tree before it is ended
//
//   node proc-tree.mjs cap   prints the cap the profile gives (0 for off)
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readQueue } from './batch-state.mjs';
import { treeOf as descendants } from './desk-wait.mjs';
import { runningHere } from './pass/shared.mjs';
import { WORKER } from './person-use.mjs';
import { psRows } from './ps-rows.mjs';
import { startsSession } from './worker-stop.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

export const CAP_DEFAULT = process.platform === 'linux' ? 10000 : 2500;
export const TREE_ROWS = Object.freeze({ 'worker-proc-cap': CAP_DEFAULT, 'worker-tree-max-procs': 300, 'worker-tree-max-gb': 16 });

// The rows through `get(key)` (a profile value or null): -> { cap, maxProcs, maxGb, problems }. A row
// unset reads as its default; one that does not read as a number, 0 or more (a whole one but for the
// GB), reads as its default too, named in `problems`.
export function treeSettings(get) {
  const v = {}, problems = [];
  for (const [k, d] of Object.entries(TREE_ROWS)) {
    const raw = get(k);
    const s = raw == null ? '' : String(raw).trim();
    if (s === '') { v[k] = d; continue; }
    const n = /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
    if (k === 'worker-tree-max-gb' ? n >= 0 : Number.isInteger(n)) v[k] = n;
    else { v[k] = d; problems.push(`\`${k}\` is "${raw}": read as ${d}`); }
  }
  return { cap: v['worker-proc-cap'], maxProcs: v['worker-tree-max-procs'], maxGb: v['worker-tree-max-gb'], problems };
}

// The one ps read per tick (ps-rows.mjs psRows): comm last, as a path may hold spaces. On Linux, which
// counts threads against the cap, each process's thread count too.
export const PS_COLUMNS = 'pid=,ppid=,pgid=,uid=,rss=,comm=';
const TICK_COLUMNS = process.platform === 'linux' ? 'pid=,ppid=,pgid=,uid=,rss=,nlwp=,comm=' : PS_COLUMNS;

const KB_PER_GB = 1024 * 1024;
const gb = (kb) => Math.round((kb / KB_PER_GB) * 10) / 10;
const isShell = (comm) => /^-?(ba|z)?sh$/.test(basename(String(comm)));

// Worker wrapper `root`'s tree in `rows` (psRows of PS_COLUMNS): -> { procs, rssKb, top: [[command,
// count]] } with the five commands most often in it, or null where `root` is not a live shell leading
// its own group (gone, or its pid reused).
export function treeOf(root, rows) {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const r = byPid.get(root);
  if (!r || r.pgid !== r.pid || !isShell(r.comm)) return null;
  const seen = descendants([root, ...rows.filter((x) => x.pgid === root).map((x) => x.pid)], rows);
  let rssKb = 0;
  const counts = new Map();
  for (const p of seen) {
    const x = byPid.get(p);
    rssKb += x.rss;
    const name = basename(String(x.comm));
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5); // cut-ok: a list of the five commands
  return { procs: seen.size, rssKb, top };
}

// The GB each running worker's tree (treeOf) holds, one figure a wrapper, two decimals. A wrapper under
// another's tree, as a worker's own test run may start, is part of that one. `rows` are psRows of
// WORKER_COLUMNS, whose first word of args stands for comm.
export const WORKER_COLUMNS = 'pid=,ppid=,pgid=,rss=,args=';
export function workerTrees(rows = psRows(WORKER_COLUMNS)) {
  const procs = rows.map((r) => ({ ...r, comm: r.args.split(/\s/, 1)[0] }));
  const roots = procs.filter((r) => WORKER.test(r.args) && r.pgid === r.pid && isShell(r.comm)).map((r) => r.pid);
  const inner = new Set(roots.flatMap((pid) => [...descendants([pid], procs)].filter((p) => p !== pid)));
  return roots.filter((pid) => !inner.has(pid)).map((pid) => Math.round(treeOf(pid, procs).rssKb / KB_PER_GB * 100) / 100);
}

// What tree `m` (treeOf) is over, one phrase per threshold `s` (treeSettings) it passes; [] for none.
export function overBy(m, s) {
  const over = [];
  if (s.maxProcs > 0 && m.procs > s.maxProcs) over.push(`${m.procs} processes, over worker-tree-max-procs ${s.maxProcs}`);
  if (s.maxGb > 0 && m.rssKb > s.maxGb * KB_PER_GB) over.push(`${gb(m.rssKb)} GB RSS, over worker-tree-max-gb ${s.maxGb}`);
  return over;
}

// The park and log text for a tree ended for `over` (overBy).
export const treeText = (m, over) => `ended by the process-tree watchdog: ${over.join('; ')} (${m.procs} processes, ${gb(m.rssKb)} GB RSS); top commands: ${m.top.map(([c, n]) => `${c} x${n}`).join(', ')}`;

// A wrapper's pid file, `<pid> <session id>`: -> { pid, session } or null.
const readPid = (file) => {
  try {
    const [p, session = null] = readFileSync(file, 'utf8').trim().split(/\s+/);
    const pid = Number(p);
    return Number.isInteger(pid) && pid > 1 ? { pid, session } : null;
  } catch { return null; }
};

// One tick's watch over `batches` ([{ name, state, queue }]): -> { lines, ended: [key], atCap }.
// `rows` is the tick's one ps read, `settings` treeSettings', `uid` the user's (as ps prints it),
// `readQueue` reads a batch's queue, `isWorker(pid, session)` whether that pid's command line starts
// the session (asked only of a tree over a threshold), `stop(batch, key, text, session)` ends that
// session's worker and holds its ticket (queue.mjs stop --session), returning its line or throwing,
// A refused stop is logged and left: the next tick measures the tree again, and the worker's process cap
// bounds it meanwhile, as it does while a pass holds the lock the stop waits on. `atCap` is the user's
// process count where it is at or over the cap (`settings.cap`, already lowered to the hard limit), else null: `count` where given (the
// user's threads on Linux, which counts those against the limit), else the user's rows in `rows`.
export function treeWatch({ batches, rows, settings: s, uid, readQueue, isWorker, stop, count = null, now = () => new Date().toISOString() }) {
  const lines = [...s.problems.map((p) => `PROC-TREE: ${p}`)];
  const ended = [];
  for (const b of batches) {
    let q;
    try { q = readQueue(b.queue); } catch { continue; }
    for (const [key, t] of Object.entries(q.tickets ?? {})) {
      if (!runningHere(t)) continue;
      // Only the wrapper of the session the queue records, and still running it: a pid file an earlier
      // session left, or its pid reused since, is not this worker.
      const rec = readPid(join(b.state, 'workers', `${key}.pid`));
      if (!rec || !t.session_id || rec.session !== t.session_id) continue;
      const root = rec.pid;
      const m = treeOf(root, rows);
      const over = m ? overBy(m, s) : [];
      if (!over.length || !isWorker(root, rec.session)) continue;
      const text = treeText(m, over);
      try { appendFileSync(join(b.state, 'logs', `${key}.log`), `${JSON.stringify({ type: 'desk_tree_kill', at: now(), procs: m.procs, rss_gb: gb(m.rssKb), top: m.top, text })}\n`); } catch { /* the supervisor log still says it */ }
      const tag = `PROC-TREE: ${key}${b.name ? ` (batch ${b.name})` : ''}`;
      try { lines.push(`${tag} ${text}: ${stop(b, key, text, rec.session)}`); ended.push(key); } catch (e) {
        lines.push(`${tag} ${text}: queue.mjs stop refused (${String(e.message).split('\n')[0]}); the next tick measures it again`);
      }
    }
  }
  const mine = count ?? rows.filter((r) => String(r.uid) === String(uid)).length;
  const atCap = s.cap > 0 && mine >= s.cap ? mine : null;
  if (atCap != null) lines.push(`PROC-CAP: you run ${mine} processes, at or over worker-proc-cap ${s.cap}: every worker's forks are refused until that falls`);
  return { lines, ended, atCap };
}

// The supervisor's step: treeWatch over the round's `batches` with the profile's rows (`get`), one ps
// read, and queue.mjs stop for a tree over a threshold (waiting at most a minute for a pass running now). -> treeWatch's result, `notices` the
// lines to notify: each tree ended, and being at the cap at most once an hour (its stamp in `standing`).
export function treeTick(batches, { get, standing, bin = HERE, ps = () => psRows(TICK_COLUMNS), now = Date.now() }) {
  const settings = treeSettings(get);
  if (!settings.cap && !settings.maxProcs && !settings.maxGb) return { lines: [], ended: [], atCap: null, notices: [] };
  const stop = (b, key, text, session) => {
    const env = { DESK_STOP_PASS_WAIT_MS: '60000', ...process.env };
    if (b.name) env.DESK_BATCH = b.name; else delete env.DESK_BATCH;
    const r = spawnSync(process.execPath, [join(bin, 'queue.mjs'), 'stop', key, '--why', text, '--session', session], { encoding: 'utf8', env, timeout: 3 * 60_000 });
    const out = String(r.stdout ?? '').trim();
    // Its worker ended and its ticket held, but its work not committed: still a stop, its line says why.
    if (r.status === 11 && out.startsWith(`${key} stopped:`)) return out;
    if (r.status !== 0) throw new Error(String(r.stderr || r.error?.message || `exit ${r.status ?? r.signal}`).trim().replace(/^queue: /, ''));
    return out;
  };
  // The whole list, read -ww: a pid-narrowed read obeys COLUMNS on procps and can cut the session flag off.
  const isWorker = (pid, session) => { try { return startsSession(psRows('pid=,args=').find((r) => r.pid === pid)?.args ?? '', session); } catch { return false; } };
  const uid = process.getuid?.() ?? '';
  const rows = ps();
  // Linux counts the user's threads against the cap: their sum, from the same read.
  const mineRows = rows.filter((r) => String(r.uid) === String(uid));
  const count = rows[0]?.nlwp != null ? mineRows.reduce((n, r) => n + (Number(r.nlwp) || 1), 0) : null;
  // The cap a worker gets is the profile's, or the hard limit where that is lower (spawn-worker.sh).
  let cap = settings.cap;
  if (cap > 0) {
    const hard = Number(spawnSync('sh', ['-c', 'ulimit -Hu'], { encoding: 'utf8' }).stdout?.trim());
    if (Number.isInteger(hard) && hard > 0 && cap > hard) cap = hard;
  }
  const w = treeWatch({ batches, rows, settings: { ...settings, cap }, uid, count, readQueue, isWorker, stop });
  const notices = w.lines.filter((l) => l.startsWith('PROC-TREE: ') && w.ended.some((k) => l.startsWith(`PROC-TREE: ${k} `)));
  if (w.atCap != null && standing) {
    const stamp = join(standing, 'proc-cap.notified');
    let last = 0;
    try { last = statSync(stamp).mtimeMs; } catch { /* never told */ }
    if (now - last >= 60 * 60_000) {
      notices.push(w.lines.at(-1));
      try { writeFileSync(stamp, `${new Date(now).toISOString()}\n`); } catch { /* told again next tick */ }
    }
  }
  return { ...w, notices };
}

const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  const cmd = process.argv[2];
  if (cmd !== 'cap') { console.error('usage: proc-tree.mjs cap'); process.exit(2); }
  // A profile that cannot be read leaves the cap at its default, never off.
  let get = () => null;
  try { get = (await import('./desk-env.mjs')).machineValue; } catch { /* the default */ }
  const safe = (k) => { try { return get(k); } catch { return null; } };
  console.log(treeSettings(safe).cap);
}
