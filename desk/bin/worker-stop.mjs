// Ending one worker session's processes, for queue.mjs stop. spawn-worker.sh records no pid it can
// trust (setsid may fork), so the session id on the command line is the handle: the claude CLI and the
// wrapper spawn-worker.sh runs it under both carry `--session-id <sid>` or `--resume <sid>`.
// And the exit file each ended session leaves: the stop row's write (writeStopRow; the row itself is
// stop-row.mjs's) and the wrapper's exit record (recordExit, its `exit` command).
// And a command run in a group of its own (runGroup), so it can be ended whole.
import { spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isMain } from './is-main.mjs';
import { sleepSync, writeTextAtomic } from './dir-lock.mjs';
import { readRows, treeTarget } from './lock-orphans.mjs';

// Every live process as { pid, ppid, pgid, stat, tty, args } (lock-orphans.mjs readRows); a zombie is
// already gone. Throws when ps cannot be read.
export function processRows() {
  const rows = readRows();
  if (!rows) throw new Error('ps could not be read');
  return rows;
}

// Whether command line `args` starts session `sid`: the flag and the id as two whole words.
export function startsSession(args, sid) {
  const words = String(args).split(/\s+/);
  return words.some((w, i) => (w === '--session-id' || w === '--resume') && words[i + 1] === sid)
    || words.includes(`--session-id=${sid}`) || words.includes(`--resume=${sid}`);
}

// What to end for session `sid`, from `rows` (processRows): { groups, pids }. Every process starting the
// session and every descendant of one is ended (lock-orphans.mjs treeTarget): the groups such a process
// leads (setsid makes the wrapper a leader; a detached child leads its own) whole, the rest by pid (no
// setsid: the group is the spawner's). Never `self`, its ancestors, or a group any of them is in.
export function workerProcs(sid, rows, self = process.pid) {
  return treeTarget(rows.filter((r) => startsSession(r.args, sid)).map((r) => r.pid), rows, self);
}

// The pids still alive of what `target` names, read from `rows` (processRows): the one rule for which
// processes a stop target covers, so the pids queue.mjs stop records are the ones endProcs signals.
export const targetPids = (target, rows) => rows.filter((r) => target.groups.includes(r.pgid) || target.pids.includes(r.pid)).map((r) => r.pid);

// A wrapper's pid file ($DESK_STATE/workers/<key>.pid), `<pid> <session id>`: -> { pid, session } or null.
export const readPid = (file) => {
  try {
    const [p, session = null] = readFileSync(file, 'utf8').trim().split(/\s+/);
    const pid = Number(p);
    return Number.isInteger(pid) && pid > 1 ? { pid, session } : null;
  } catch { return null; }
};

// Session `sid`'s pid record, { pid, session, at }, `at` when it was written (ms, null unread): the pid
// file's while it names `sid`, else `kept`, the same record read before another session wrote the file.
export function writerRecord(pidFile, sid, kept = null) {
  const rec = readPid(pidFile);
  if (rec?.session !== sid) return kept?.session === sid ? kept : null;
  const at = writtenAt(pidFile);
  return { ...rec, at: Number.isFinite(at) ? at : null };
}

// The pids of `rows` (processRows) left in process group `id`, which a run led and recorded `at` (ms, null
// unread). None where that was before this computer last started (`bootMs`), as the group went with the
// restart and its number may be another's now. Nor where a process that is not the run's (`leads(row)`)
// holds the leader's own pid: a pid is given out again only once no group has its number.
export function groupLeft({ id, at = null }, rows, { bootMs = null, leads = () => false } = {}) {
  if (bootMs != null && (at ?? Infinity) < bootMs) return [];
  const leader = rows.find((r) => r.pid === id);
  return leader && !leads(leader) ? [] : rows.filter((r) => r.pgid === id).map((r) => r.pid);
}

// Why session `sid`'s writer is not known to have ended, or null where it has: a second writer may start
// on its branch only on null. It has not ended while a process still runs the session, or while one is
// left in the group its wrapper led (`pidFile`, groupLeft), whose parent is gone and whose command line
// names no session. An unread process table is never taken as an end. With `strict`, neither
// is a session no pid file names, nor one whose worktree processes work in: `users` is those
// (suite-wait.mjs dirUsers), null where they could not be read. `kept` is a record of `sid` read earlier
// (writerRecord), for one whose pid file a later session has written over.
export function writerHeld(sid, { pidFile, kept = null, rows = processRows, bootMs = null, strict = false, users = null }) {
  let table;
  try { table = rows(); } catch (e) { return `the process table could not be read (${e.message})`; }
  const running = targetPids(workerProcs(sid, table), table);
  if (running.length) return `pid ${running.join(', ')} still runs session ${sid}`;
  const rec = writerRecord(pidFile, sid, kept);
  const left = rec ? groupLeft({ id: rec.pid, at: rec.at }, table, { bootMs }) : [];
  if (left.length) return `pid ${left.join(', ')} is left in process group ${rec.pid}, which session ${sid} ran in`;
  if (!strict) return null;
  if (!rec) return `no record names the process group session ${sid} ran in`;
  if (!users) return 'the processes working in its worktree could not be read';
  return users.length ? `pid ${users.map((u) => u.pid).join(', ')} works in its worktree` : null;
}
// Whether session `sid` exited by itself: its wrapper recorded an exit code no signal gave. A killed one
// left no record, or a signal's code.
export function exitedItself(exitFile, sid) {
  const e = readExit(exitFile);
  return e?.session === sid && Number.isInteger(e.code) && e.code < 128;
}
// Why the last session that wrote to `key`'s branch is not known to have ended, or null: writerHeld, for
// one that did not exit by itself. `workers` is the state folder's workers/. Its pid file names the last
// session that ran, so one the queue no longer names (`sid` null: a stop, a start that failed, a base fix
// try that ended) is still checked; where `sid` names another, both are.
export function lastWriterHeld(workers, key, sid, opts = {}) {
  const pidFile = join(workers, `${key}.pid`);
  for (const s of new Set([sid, readPid(pidFile)?.session])) {
    const held = s && !exitedItself(join(workers, `${key}.exit.json`), s) ? writerHeld(s, { pidFile, ...opts }) : null;
    if (held) return held;
  }
  return null;
}
// Copies what lastWriterHeld reads of `key` from one state folder's workers/ to another's, for a ticket
// moved between batches. The times go too: writerHeld tells a group from before a restart by them.
export function carryWriter(from, to, key) {
  for (const name of [`${key}.pid`, `${key}.exit.json`]) {
    if (!existsSync(join(from, name))) continue;
    const { atime, mtime } = statSync(join(from, name));
    mkdirSync(to, { recursive: true });
    copyFileSync(join(from, name), join(to, name));
    utimesSync(join(to, name), atime, mtime);
  }
}
const writtenAt = (file) => { try { return statSync(file).mtimeMs; } catch { return Infinity; } };

// SIGTERM every group and pid `target` names, wait up to `graceMs` for them to go, then SIGKILL what is
// left and wait up to `killMs`. -> { ended: [pid], left: [pid] }: those that were signalled and went,
// and those still alive at the end.
export function endProcs(target, { graceMs = 10_000, killMs = 3_000, rows = processRows, kill = (p, s) => process.kill(p, s) } = {}) {
  const before = targetPids(target, rows());
  // A SIGKILL goes only to what is still alive, so a pid freed since the SIGTERM is never signalled.
  const signal = (sig, alive = null) => {
    const live = alive && rows().filter((r) => alive.includes(r.pid));
    for (const g of target.groups) if (!live || live.some((r) => r.pgid === g)) { try { kill(-g, sig); } catch { /* already gone */ } }
    for (const p of target.pids) if (!alive || alive.includes(p)) { try { kill(p, sig); } catch { /* already gone */ } }
  };
  const waitGone = (ms) => {
    for (const until = Date.now() + ms; ;) {
      const now = targetPids(target, rows());
      if (!now.length || Date.now() >= until) return now;
      sleepSync(100);
    }
  };
  signal('SIGTERM');
  let still = waitGone(graceMs);
  if (still.length) {
    signal('SIGKILL', still);
    still = waitGone(killMs);
  }
  return { ended: before.filter((p) => !still.includes(p)), left: still };
}

// ---- a command in its own group ------------------------------------------
const STOPS = ['SIGTERM', 'SIGINT', 'SIGHUP'];
// Holds the command until a line arrives on descriptor 3; a pipe that closes without one starts nothing.
const GATE = 'read -r go <&3 && exec 3<&- "$@"';
// Runs `cmd` in a process group of its own, so a stop sent to this process reaches everything the command
// started, not only a wrapper shell. With `ready(group)`, the command starts only once that returned true: until
// then nothing of it has run, and nothing does where this process dies first. -> its exit code, once it ends:
// 127 where it could not start, 128 where a signal ended it.
export function runGroup(cmd, { say, ready = null }) {
  const [bin, args] = ready ? ['/bin/sh', ['-c', GATE, 'sh', ...cmd]] : [cmd[0], cmd.slice(1)]; // cut-ok: a list of arguments
  const child = spawn(bin, args, { stdio: ['inherit', 'inherit', 'inherit', ...(ready ? ['pipe'] : [])], detached: true });
  const forward = STOPS.map((s) => [s, () => { try { process.kill(-child.pid, s); } catch { /* already gone */ } }]);
  for (const [s, f] of forward) process.on(s, f);
  const code = new Promise((done) => {
    child.on('error', (e) => { say(`${cmd[0]} could not start: ${e.message}`); done(127); });
    child.on('exit', (c, sig) => done(c ?? (sig ? 128 : 1)));
  });
  if (ready && child.pid) {
    const gate = child.stdio[3];
    gate.on('error', () => { /* the command has gone: its exit says so */ });
    gate.end(ready(child.pid) ? 'go\n' : '');
  }
  return code.finally(() => { for (const [s, f] of forward) process.off(s, f); });
}

// ---- the exit file -------------------------------------------------------
// Whether `file` was written at or after `since` (a file the session's spawn wrote): false when
// either cannot be read.
export function writtenSince(file, since) {
  try { return statSync(file).mtimeMs >= statSync(since).mtimeMs; } catch { return false; }
}

const readExit = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
// One line, as the wrapper's own printf writes it, so a session with no stop row reads exactly as before.
const writeExit = (file, rec) => writeTextAtomic(file, `${JSON.stringify(rec)}\n`);

// Writes `row` as session `sid`'s stop row into exit file `file`, keeping the code and time the spawn's
// wrapper recorded for that session, and replacing a record left by an earlier session; then appends
// it to the ticket's stop history (stopsFile), with the attempt it ends (attemptOf) where one is recorded.
export function writeStopRow(file, sid, row) {
  mergeExit(file, sid, { stop: row });
  appendFileSync(stopsFile(file), `${JSON.stringify({ session: sid, ...attemptOf(file, sid), ...row })}\n`);
}
export const stopsFile = (exitFile) => exitFile.replace(/\.exit\.json$/, '') + '.stops.jsonl';
export const runsFile = (exitFile) => exitFile.replace(/\.exit\.json$/, '') + '.runs.jsonl';

// Session `sid`'s start record in the ticket's runs file (spawn-worker.sh's phase0-report.mjs spawn-line,
// the one kind of line there carrying `desk_commit`), or null.
export function startOf(runs, sid) {
  let text = '';
  try { text = readFileSync(runs, 'utf8'); } catch { return null; }
  let hit = null;
  for (const l of text.split('\n')) {
    let r;
    try { r = JSON.parse(l); } catch { continue; }
    if (r && typeof r === 'object' && 'desk_commit' in r && r.session === sid) hit = r;
  }
  return hit;
}

// The start that superseded session `sid` in the ticket's runs file: the latest start of another session
// recorded after `sid`'s own, or null. A start row is written best-effort (spawn-worker.sh), so a session
// whose own row is missing is never called superseded: an older attempt's row would read as newer.
export function supersededBy(runs, sid) {
  let text = '';
  try { text = readFileSync(runs, 'utf8'); } catch { return null; }
  let own = false, later = null;
  for (const l of text.split('\n')) {
    let r;
    try { r = JSON.parse(l); } catch { continue; }
    if (!r || typeof r !== 'object' || !('desk_commit' in r) || !r.session) continue;
    if (r.session === sid) { own = true; later = null; } else if (own) later = r;
  }
  return later;
}

// The attempt session `sid` ran, for its stop row: the attempt, runner and subscription its start
// recorded, the host it started on and the worker policy installed there, and how it ended and the model
// and effort it was seen running at where its exit record says. Each read from its start, never from the
// repo's coding pin or the host's policy now. -> {} where neither is recorded.
function attemptOf(exitFile, sid) {
  const s = startOf(runsFile(exitFile), sid);
  const e = readExit(exitFile);
  const ended = e?.session === sid ? e : {};
  return Object.fromEntries(Object.entries({ attempt: s?.attempt, runner: s?.runner, subscription: s?.subscription, host: s?.host?.name,
    policy_revision: s?.host?.policy_revision, reason: ended.reason, observed: ended.observed })
    .filter(([, v]) => v != null));
}

// Adds `fields` (a stop row, a Codex attempt's exit evidence) to session `sid`'s record in exit file
// `file`, keeping what is there for that session; a record left by an earlier session is replaced. A
// session a later start superseded (supersededBy) writes nothing here: the file is that start's.
export function mergeExit(file, sid, fields) {
  if (supersededBy(runsFile(file), sid)) return;
  const e = readExit(file);
  mkdirSync(dirname(file), { recursive: true });
  writeExit(file, { ...(e?.session === sid ? e : { session: sid }), ...fields });
}

// The record spawn-worker.sh's wrapper writes once its session's process exits: { session, code, at },
// keeping what the pass or the worker already wrote for that session (a kill's stop row, a Codex
// attempt's exit evidence), which a plain overwrite would drop. Nothing for a superseded session, as mergeExit.
export function recordExit(file, sid, code, at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')) {
  if (supersededBy(runsFile(file), sid)) return;
  const e = readExit(file);
  const { session: _s, code: _c, at: _a, ...kept } = e?.session === sid ? e : {};
  writeExit(file, { session: sid, code, at, ...kept });
}

// `worker-stop.mjs exit <exit file> <session> <code> [<at>]`: recordExit, for spawn-worker.sh's wrapper.
const usage = () => { console.error('usage: worker-stop.mjs exit <exit file> <session> <code> [<at>]'); process.exit(2); };
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  exit(file, sid, code, at) {
    if (!file || !sid || !/^-?\d+$/.test(code ?? '')) usage();
    recordExit(file, sid, Number(code), ...(at ? [at] : []));
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(...args);
}
