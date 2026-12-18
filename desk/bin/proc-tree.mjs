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
import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readQueue } from './batch-state.mjs';
import { treeOf as descendants } from './desk-wait.mjs';
import { endTarget } from './lock-orphans.mjs';
import { runningHere } from './pass/shared.mjs';
import { psRows } from './ps-rows.mjs';
import { endProcs, processRows, startsSession } from './worker-stop.mjs';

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

// The one ps read per tick (ps-rows.mjs psRows): comm last, as a path may hold spaces.
export const PS_COLUMNS = 'pid=,ppid=,pgid=,uid=,rss=,comm=';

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
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
  return { procs: seen.size, rssKb, top };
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
// queue.mjs stop's refusal when a pass held its lock past the wait (queue.mjs claimPassLock).
const PASS_BUSY = /^a pass is running \(pid .*\) and did not finish within/;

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
// `endTree(root, session)` ends a tree directly, for a stop that waited out a pass, while its root
// still runs that session, and `park(batch, key, text, session)` then holds its ticket while it runs that
// session (queue.mjs park --kind stopped --session), so no pass resumes it into the same runaway. `atCap` is the user's process count where it is at or
// over the cap (`settings.cap`, already lowered to the hard limit), else null: `count` where given (the
// user's threads on Linux, which counts those against the limit), else the user's rows in `rows`.
export function treeWatch({ batches, rows, settings: s, uid, readQueue, isWorker, stop, endTree, park, count = null, now = () => new Date().toISOString() }) {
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
      let said;
      try { said = stop(b, key, text, rec.session); } catch (e) {
        const why = String(e.message).split('\n')[0];
        // Only a stop that waited out a pass is gone round: the runaway cannot wait for the pass. Any
        // other refusal (another session now, the worker already done or not ended) is left as it says.
        if (!PASS_BUSY.test(why)) { lines.push(`${tag} ${text}: queue.mjs stop refused (${why}), so nothing more was done`); continue; }
        const left = endTree(root, rec.session);
        if (left == null) { lines.push(`${tag} was over its limit, but queue.mjs stop refused (${why}) and pid ${root} no longer runs its session, so nothing was ended`); continue; }
        // A tree that outlived SIGKILL stays running, so the next tick measures it again.
        if (left.length) { lines.push(`${tag} ${text}: queue.mjs stop refused (${why}), and ending its tree directly left pid ${left.join(', ')} alive; it stays running for the next tick`); continue; }
        let held;
        try { park(b, key, `stopped by the process-tree watchdog at ${now()}, ${text}. Starts again only once you let it`, rec.session); held = 'held'; } catch (p) { held = `not held (${String(p.message).split('\n')[0]})`; }
        said = `queue.mjs stop refused (${why}), so its tree was ended directly, and its ticket ${held}`;
      }
      ended.push(key);
      lines.push(`${tag} ${text}: ${said}`);
    }
  }
  const mine = count ?? rows.filter((r) => String(r.uid) === String(uid)).length;
  const atCap = s.cap > 0 && mine >= s.cap ? mine : null;
  if (atCap != null) lines.push(`PROC-CAP: you run ${mine} processes, at or over worker-proc-cap ${s.cap}: every worker's forks are refused until that falls`);
  return { lines, ended, atCap };
}

// The supervisor's step: treeWatch over the round's `batches` with the profile's rows (`get`), one ps
// read, queue.mjs stop for a tree over a threshold (waiting at most a minute for a pass running now),
// and worker-stop.mjs endProcs on a tree whose stop was refused. -> treeWatch's result, `notices` the
// lines to notify: each tree ended, and being at the cap at most once an hour (its stamp in `standing`).
export function treeTick(batches, { get, standing, bin = HERE, ps = () => psRows(PS_COLUMNS), now = Date.now() }) {
  const settings = treeSettings(get);
  if (!settings.cap && !settings.maxProcs && !settings.maxGb) return { lines: [], ended: [], atCap: null, notices: [] };
  const queue = (b, ...args) => {
    const env = { ...process.env, DESK_STOP_PASS_WAIT_MS: '60000' };
    if (b.name) env.DESK_BATCH = b.name; else delete env.DESK_BATCH;
    const r = spawnSync(process.execPath, [join(bin, 'queue.mjs'), ...args], { encoding: 'utf8', env, timeout: 3 * 60_000 });
    if (r.status !== 0) throw new Error(String(r.stderr || r.error?.message || `exit ${r.status ?? r.signal}`).trim());
    return String(r.stdout).trim();
  };
  const stop = (b, key, text, session) => queue(b, 'stop', key, '--why', text, '--session', session);
  const park = (b, key, text, session) => queue(b, 'park', key, '--kind', 'stopped', '--session', session, text);
  const isWorker = (pid, session) => startsSession(spawnSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout ?? '', session);
  const endTree = (root, session) => {
    if (!isWorker(root, session)) return null;
    return endProcs(endTarget(root, processRows())).left;
  };
  const uid = process.getuid?.() ?? '';
  const rows = ps();
  // The cap a worker gets is the profile's, or the hard limit where that is lower (spawn-worker.sh), and
  // Linux counts the user's threads against it. Both are read only once the user's processes come near
  // it (each Linux process a few threads), so a tick well under it costs the one ps read.
  let cap = settings.cap, count = null;
  const linux = process.platform === 'linux';
  if (cap > 0 && rows.filter((r) => String(r.uid) === String(uid)).length * (linux ? 20 : 1) >= cap / 2) {
    const hard = Number(spawnSync('sh', ['-c', 'ulimit -Hu'], { encoding: 'utf8' }).stdout?.trim());
    if (Number.isInteger(hard) && hard > 0 && cap > hard) cap = hard;
    if (linux) {
      const t = spawnSync('ps', ['-L', '-u', String(uid), '-o', 'lwp='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      if (t.status === 0) count = t.stdout.split('\n').filter((l) => l.trim()).length;
    }
  }
  const w = treeWatch({ batches, rows, settings: { ...settings, cap }, uid, count, readQueue, isWorker, stop, endTree, park });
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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cmd = process.argv[2];
  if (cmd !== 'cap') { console.error('usage: proc-tree.mjs cap'); process.exit(2); }
  // A profile that cannot be read leaves the cap at its default, never off.
  let get = () => null;
  try { get = (await import('./desk-env.mjs')).machineValue; } catch { /* the default */ }
  const safe = (k) => { try { return get(k); } catch { return null; } };
  console.log(treeSettings(safe).cap);
}
