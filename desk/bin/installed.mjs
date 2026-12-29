#!/usr/bin/env node
// The installed desk version, and moving what still runs onto it. install.sh runs both at the end:
//   node installed.mjs record <checkout> [<release dir>]   write <DESK_HOME>/installed.json: the commit
//                                          installed from (and the release's own release.json), and
//                                          a move to another commit in the release watch's releases.jsonl
//   node installed.mjs version             print the installed commit (nothing when none is recorded)
//   node installed.mjs running             print the commit of the release this script runs from (the
//                                          installed one outside a release folder)
//   node installed.mjs restart             restart each running merge driver that is between loops, and
//                                          rewrite and reload each loaded supervisor agent; one line each
//   node installed.mjs prune               delete all but the newest three releases, never the current one
//                                          nor one the release watch holds (releases/.held)
//   node installed.mjs rollback            make the release before the current one current (exit 1: none)
//
// install.sh puts each install in a release folder of its own, so a running merge driver keeps its old copy until it is
// started again. A driver is restarted only while it waits between loops (its one child is `sleep`, or
// `mirror.mjs wait` with mirror reads on): one mid-loop may be merging, so it is left, and a supervisor
// tick restarts it the same way once it waits between loops (supervisor.mjs moveDriver). Each one is
// started again with the tickets and deps it was given, from its repo's §2 Primary repo root, except
// that the repo's one driver (--all-batches) starts again as one, and so does a handed-over batch's
// driver that was given no deps: a repo's per-batch drivers become its one driver.
import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync, openSync, closeSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { namedBatches } from './batches.mjs';
import { gitAnswer } from './git-answers.mjs';
import { parsedFile } from './parse-cache.mjs';
import { ghCallPath } from './gh-calls.mjs';
import { supervisorLabel, backend, systemctl, launchdDomain } from './run-by.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const AGENTS = join(E.HOME, 'Library', 'LaunchAgents');
export const plistPath = (slug) => join(AGENTS, `${supervisorLabel(slug)}.plist`);
// The systemd user units, `<label>.service` and `<label>.timer`, where systemd reads a user's own.
export const unitDir = () => join(process.env.XDG_CONFIG_HOME || join(E.HOME, '.config'), 'systemd', 'user');
export const unitPath = (slug, kind) => join(unitDir(), `${supervisorLabel(slug)}.${kind}`);
// A launchd job, `job` its keys and values, as plist text.
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function plistValue(v, pad) {
  if (typeof v === 'boolean') return `${pad}<${v}/>`;
  if (typeof v === 'number') return `${pad}<integer>${v}</integer>`;
  if (Array.isArray(v)) return `${pad}<array>\n${v.map((x) => plistValue(x, `${pad}\t`)).join('\n')}\n${pad}</array>`;
  if (v && typeof v === 'object') {
    const rows = Object.entries(v).map(([k, x]) => `${pad}\t<key>${xml(k)}</key>\n${plistValue(x, `${pad}\t`)}`);
    return `${pad}<dict>\n${rows.join('\n')}\n${pad}</dict>`;
  }
  return `${pad}<string>${xml(v)}</string>`;
}
export function plist(job) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${plistValue(job, '')}\n</plist>\n`;
}
// Writes launchd job `job` to `file` and loads it in place of any loaded copy, or leaves it as it is
// when the file already holds that definition and `loaded()` says it is loaded (unless `reload`).
// `bootout` of a running job returns before launchd has torn it down, and a `bootstrap` then fails, so
// it waits for the label to go (waitFor, up to WAIT_MS) and retries a failed bootstrap with back-off.
//   -> { changed } | { error }
const BOOTSTRAP_BACKOFF_MS = Number(process.env.DESK_BOOTSTRAP_BACKOFF_MS) || 500;
const BOOTSTRAP_TRIES = 4;
export function loadLaunchd(job, file, { loaded, reload = false }) {
  const text = plist(job);
  if (!reload && existsSync(file) && readFileSync(file, 'utf8') === text && loaded()) return { changed: false };
  mkdirSync(AGENTS, { recursive: true });
  if (loaded()) {
    spawnSync('launchctl', ['bootout', `${launchdDomain()}/${job.Label}`], { encoding: 'utf8' });
    waitFor(() => !loaded());
  }
  writeFileSync(file, text);
  let r;
  for (let i = 0; i < BOOTSTRAP_TRIES; i++) {
    if (i) sleep(BOOTSTRAP_BACKOFF_MS * 2 ** (i - 1));
    r = spawnSync('launchctl', ['bootstrap', launchdDomain(), file], { encoding: 'utf8' });
    if (r.status === 0) return { changed: true };
  }
  return { error: `launchctl bootstrap ${launchdDomain()} ${file} failed ${BOOTSTRAP_TRIES} times: ${(r.stderr || r.stdout || '').trim().replace(/\s*\n\s*/g, ' ')}` };
}
// A value inside a systemd unit's double quotes: systemd reads C escapes there and % as a specifier.
export const unitQuote = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
// The seconds between a repo's supervisor passes when its install names none (supervisor.mjs install).
export const DEFAULT_PASS_INTERVAL_S = 180;
// The installed supervisor's interval in seconds: '?' for a plist or timer without one, null when not installed.
export function installedInterval(slug) {
  if (backend() === 'systemd') {
    if (!existsSync(unitPath(slug, 'service')) || !existsSync(unitPath(slug, 'timer'))) return null;
    return String(readUnit('', readFileSync(unitPath(slug, 'timer'), 'utf8')).every ?? '?');
  }
  return existsSync(plistPath(slug)) ? String(readPlist(readFileSync(plistPath(slug), 'utf8')).every ?? '?') : null;
}
const WAIT_MS = Number(process.env.DESK_RESTART_WAIT_MS) || 10_000;

export const installedFile = (home = E.deskHome()) => join(home, 'installed.json');
// {commit, dirty, at, from}, or null when no install has recorded one.
// Parsed once while the file is unchanged (parse-cache.mjs); each read takes its own copy.
export function readInstalled(home = E.deskHome()) {
  const v = parsedFile('installed', installedFile(home), () => { try { const j = JSON.parse(readFileSync(installedFile(home), 'utf8')); return j?.commit ? j : null; } catch { return null; } });
  return v && { ...v };
}
// The commit recorded for the desk a script in `bin` runs: its release folder's release.json, else
// outside a release folder the installed one (installed.json); null where that record does not read.
export function recordedCommit(home = E.deskHome(), bin = HERE) {
  const dir = E.releaseDirOf(bin, home);
  if (!dir) return readInstalled(home)?.commit ?? null;
  try { return JSON.parse(readFileSync(join(dir, RELEASE_FILE), 'utf8'))?.commit || null; } catch { return null; }
}
// The desk version this script runs: its release folder's (releaseCommit), so one started from an older
// release reads as old whatever is installed since. Outside a release folder, the installed commit, or null.
export function runningVersion(home = E.deskHome()) {
  const dir = E.releaseDirOf(HERE, home);
  return dir ? releaseCommit(basename(dir), { commit: recordedCommit(home) }) : recordedCommit(home);
}
// A process runs old code when an installed version is known and the one it started at is not it.
export const oldCode = (version, installed = readInstalled()) => Boolean(installed?.commit) && version !== installed.commit;

// A source that is not a git checkout has no commit, so it gets one of its own for this install: the
// version before it must not stay recorded, or what started on older code would read as current.
// `dirty` means a tracked file differs from the commit; untracked files are not installed code.
// With a release folder, the same record is written into it as release.json, which rollback reads.
function record(src, release = null) {
  // No timeout: an install waits for git rather than recording a slow checkout as unversioned.
  const git = gitIn(src, 0);
  const head = git('rev-parse', 'HEAD');
  const at = new Date().toISOString();
  const v = head.status === 0
    ? { commit: head.stdout.trim(), dirty: Boolean(git('status', '--porcelain', '--untracked-files=no').stdout.trim()), at, from: src }
    : { commit: `unversioned-${at}`, dirty: null, at, from: src };
  if (release) {
    v.release = basename(release);
    writeFileSync(join(release, RELEASE_FILE), `${JSON.stringify(v, null, 2)}\n`);
  }
  const before = readInstalled();
  mkdirSync(E.deskHome(), { recursive: true });
  writeFileSync(installedFile(), `${JSON.stringify(v, null, 2)}\n`);
  return { v, ...movedFrom(git, before?.commit, v) };
}
// The install's move for the release watch, as {move: {at, from, to, merges}}, or {} when there is none to
// judge: the commit unchanged, or either end no git commit (a first install, an unversioned source).
// Only a clean move forward along origin/main is a release, as the auto-release installs one: a move
// back, off main or with uncommitted changes gives {why}, said and not recorded, since a trip would pin
// `from` and revert main's merges between the two. `merges` counts main's own commits between them,
// first parent only, as the auto-release does.
const SHA = /^[0-9a-f]{40}$/;
const MAIN_REF = 'refs/remotes/origin/main';
function movedFrom(git, from, v) {
  if (!SHA.test(from ?? '') || !SHA.test(v.commit) || from === v.commit) return {};
  const skip = (why) => ({ why: `the move ${from.slice(0, 12)} -> ${v.commit.slice(0, 12)} is not recorded for the release watch: ${why}` }); // cut-ok: a sha
  if (v.dirty) return skip('the checkout has uncommitted changes');
  const f = forwardOnMain(git, from, v.commit);
  return f.why ? skip(f.why) : { move: { at: v.at, from, to: v.commit, merges: f.merges } };
}
// A git runner on checkout `dir`, as forwardOnMain takes it; a timeout of 0 waits for git. A question about
// fixed commits git has answered before is answered from git-answers.mjs.
export const gitIn = (dir, timeout = 10_000) => (...a) => {
  const args = ['-C', dir, ...a];
  return gitAnswer(args, () => spawnSync('git', args, { encoding: 'utf8', timeout }));
};
// main's own commits after `from` up to `to`, first parent only, as the auto-release counts them, in the
// checkout `git` runs on (gitIn), or null when git could not count them. A `git` that answers with a
// promise of that result (build-memo.mjs spawnAsync) gets a promise of the count.
export function mainCommitsBetween(git, from, to) {
  const n = git('rev-list', '--first-parent', '--count', `${from}..${to}`);
  const count = (r) => { const c = Number(String(r.stdout ?? '').trim()); return r.status === 0 && Number.isInteger(c) ? c : null; };
  return n instanceof Promise ? n.then(count) : count(n);
}
// Whether `to` is a move forward from `from` along origin/main in the checkout `git` runs on (gitIn):
// {merges}, main's own commits between them, first parent only, as the auto-release counts them; else
// {why} it is no release. The release watch's record and the app's "Desk updated" toast both ask it.
export function forwardOnMain(git, from, to) {
  if (git('merge-base', '--is-ancestor', from, to).status !== 0) return { why: `${String(from).slice(0, 12)} is not an ancestor of it` }; // cut-ok: a sha
  if (git('merge-base', '--is-ancestor', to, MAIN_REF).status !== 0) return { why: `it is not on ${MAIN_REF.replace('refs/remotes/', '')}` };
  const merges = mainCommitsBetween(git, from, to);
  return merges != null ? { merges } : { why: 'the merges between them could not be counted' };
}
// forwardOnMain's merges in checkout `dir`, or undefined for no release: what desk-ui's toast counts,
// run in a worker thread there (desk-ui-offthread.mjs), as git would hold the server's requests.
export const releasedMerges = (dir, from, to) => forwardOnMain(gitIn(dir), from, to).merges;
// Whether the installed release holds a merge into `repo` (owner/name), given as the commits it may have
// landed as (`shas`, any of them missing): {holds, note?}, or {error} where that cannot be read. A merge into
// any other repo than desk's own is in no release, so nothing has to wait for one.
export function releaseHolds(shas, repo, installed = readInstalled()) {
  if (!installed?.from) return { error: 'no installed desk release is recorded' };
  const git = gitIn(installed.from);
  const home = E.ownerRepoFromUrl(String(git('remote', 'get-url', 'origin').stdout ?? '').trim());
  if (!home) return { error: `${installed.from}, which desk was installed from, names no GitHub repo` };
  if (home.toLowerCase() !== String(repo).toLowerCase()) return { holds: true };
  if (git('cat-file', '-e', `${installed.commit}^{commit}`).status !== 0) return { error: `the installed release ${installed.commit} is no commit in ${installed.from}` };
  const known = shas.filter((s) => SHA.test(s ?? ''));
  if (!known.length) return { holds: false, note: 'its merge commit is not recorded yet' };
  // A merge that checkout has not fetched is not in the release either, as every commit in the release is there.
  return known.some((s) => git('merge-base', '--is-ancestor', s, installed.commit).status === 0) ? { holds: true }
    : { holds: false, note: `installed: ${installed.commit.slice(0, 12)}` }; // cut-ok: a sha
}
// Records the move in the release watch's releases.jsonl, the one row a release gets whoever installed it.
async function recordMove(move) {
  const [{ recordRelease }, { maintDir }] = await Promise.all([import('./release-watch.mjs'), import('./maintenance.mjs')]);
  recordRelease(maintDir(), move);
}

// ---- releases --------------------------------------------------------------------------------
// install.sh puts desk's scripts and templates in <DESK_HOME>/releases/<name>/{bin,templates};
// `current` is a relative link to the live one, and <DESK_HOME>/bin and /templates link through it.
// A release's order is its release.json `at` (when it last went live), else its folder's mtime.
export const KEEP_RELEASES = 3;
const RELEASE_FILE = 'release.json';
// A release's version: its release.json commit, else release-<name>. Rollback records it as installed and
// a driver started from the release records it in its lock, so the two compare equal.
export const releaseCommit = (name, info) => info?.commit || `release-${name}`;
export const releasesDir = (home = E.deskHome()) => join(home, 'releases');
export function currentRelease(home = E.deskHome()) {
  try { return basename(readlinkSync(join(home, 'current'))); } catch { return null; }
}
export function releases(home = E.deskHome()) {
  const dir = releasesDir(home);
  const out = [];
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (name.startsWith('.') || !statSync(join(dir, name)).isDirectory()) continue;
    let info = null;
    try { info = JSON.parse(readFileSync(join(dir, name, RELEASE_FILE), 'utf8')); } catch { /* none written */ }
    const t = Date.parse(info?.at ?? '');
    out.push({ name, info, at: Number.isNaN(t) ? statSync(join(dir, name)).mtimeMs : t });
  }
  return out.sort((a, b) => a.at - b.at || a.name.localeCompare(b.name));
}
// Points `current` at releases/<name> in one rename, so no reader ever finds it missing.
export function makeCurrent(name, home = E.deskHome()) {
  const tmp = join(home, `.current.${process.pid}`);
  rmSync(tmp, { force: true });
  symlinkSync(join('releases', name), tmp);
  renameSync(tmp, join(home, 'current'));
}
// The commits the release watch may still roll back to (release-watch.mjs), one per line: their releases
// are kept past `keep`.
export const heldFile = (home = E.deskHome()) => join(releasesDir(home), '.held');
export function heldCommits(home = E.deskHome()) {
  try { return new Set(readFileSync(heldFile(home), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)); } catch { return new Set(); }
}
export function holdReleases(commits, home = E.deskHome()) {
  mkdirSync(releasesDir(home), { recursive: true });
  writeFileSync(heldFile(home), [...new Set(commits.filter(Boolean))].map((c) => `${c}\n`).join(''));
}
// Deletes all but the newest `keep` releases, never the current one nor a held one. One line per release deleted.
export function pruneReleases(keep = KEEP_RELEASES, home = E.deskHome()) {
  const cur = currentRelease(home);
  const held = heldCommits(home);
  const list = releases(home);
  return list.slice(0, Math.max(0, list.length - keep)).filter((r) => r.name !== cur && !held.has(releaseCommit(r.name, r.info))).map((r) => {
    rmSync(join(releasesDir(home), r.name), { recursive: true, force: true });
    return `removed release ${r.name} (only the newest ${keep} are kept)`;
  });
}
// Makes the release before the current one current, and records its commit as installed.
// {ok, line}; with no earlier release, nothing changes.
export function rollback(home = E.deskHome()) {
  const cur = currentRelease(home);
  const list = releases(home);
  const at = list.findIndex((r) => r.name === cur);
  if (at < 1) {
    return { ok: false, line: `nothing rolled back: there is no earlier release than ${cur ? `the current one (${cur})` : 'what is installed'} in ${releasesDir(home)}` };
  }
  const prev = list[at - 1];
  return { ok: true, line: `rolled back from release ${cur} to ${prev.name} (commit ${makeLive(prev, home)})` };
}
// Makes release `r` (one of releases()) current and records its commit as installed. -> that commit
export function makeLive(r, home = E.deskHome()) {
  makeCurrent(r.name, home);
  const v = { commit: releaseCommit(r.name, r.info), dirty: r.info?.dirty ?? null, at: new Date().toISOString(), from: r.info?.from ?? null, release: r.name };
  writeFileSync(installedFile(home), `${JSON.stringify(v, null, 2)}\n`);
  return v.commit;
}

// ---- merge drivers ---------------------------------------------------------------------------
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function waitFor(ok, ms = WAIT_MS) {
  for (const end = Date.now() + ms; Date.now() < end; sleep(200)) if (ok()) return true;
  return ok();
}
// `lock` is a batch's own lock, or E.REPO_DRIVER_LOCK, the one the repo's one driver holds.
const BATCH_LOCK = 'merge-driver.lock.d';
const lockPid = (dir, lock = BATCH_LOCK) => { try { return Number(readFileSync(join(dir, lock, 'pid'), 'utf8').trim()) || null; } catch { return null; } };
// The desk version the driver holding the lock in `dir` started at, or null with none written. Read
// once while the file is unchanged (parse-cache.mjs).
export const lockVersion = (dir, lock = BATCH_LOCK) => parsedFile('lock version', join(dir, lock, 'version'),
  () => { try { return readFileSync(join(dir, lock, 'version'), 'utf8').trim() || null; } catch { return null; } });

// Every process as {pid, ppid, comm, args}, from one ps. Throws when ps cannot be read.
function processes() {
  return E.psRows('pid=,ppid=,comm=,args=').map((p) => ({ ...p, comm: basename(p.comm) }));
}

// --tickets and --deps from a driver's command line, and `all` for the repo's one driver
// (--all-batches), or null when it names no tickets and is not that. No id or deps entry starts with
// `--`, so each flag's words run to the next flag.
export function driverArgs(args) {
  const words = String(args).trim().split(/\s+/);
  const at = words.findIndex((w) => /(^|\/)merge-driver\.sh$/.test(w));
  if (at < 0) return null;
  const out = { tickets: [], deps: [] };
  let into = null;
  for (const w of words.slice(at + 1)) {
    if (w === '--tickets') into = out.tickets;
    else if (w === '--deps') into = out.deps;
    else if (w === '--all-batches') { out.all = true; into = null; }
    else if (w.startsWith('--')) into = null;
    // A deps entry keeps its commas (succ:pred,pred); tickets may be comma-separated.
    else if (into === out.deps) into.push(w);
    else if (into) into.push(...w.split(',').filter(Boolean));
  }
  return out.tickets.length || out.all ? out : null;
}

// The batch state directories under ~/.desk-autopilot whose merge driver is alive: each repo's standing
// batch (`batch` null), then its named batches under `batches/<name>/`, after the repo's one driver. A
// driver is listed once, at the first lock it holds: the repo's one driver holds the repo's lock and
// points the lock of each batch it merges for. Each is { slug, batch, dir, pid, lock }: `lock` names
// the lock in `dir` it holds, which lockVersion reads.
export function runningDrivers(root = join(E.HOME, '.desk-autopilot')) {
  const out = [];
  const seen = new Set();
  const add = (slug, batch, dir, lock = BATCH_LOCK) => {
    const pid = lockPid(dir, lock);
    if (pid && alive(pid) && !seen.has(pid)) { seen.add(pid); out.push({ slug, batch, dir, pid, lock }); }
  };
  for (const slug of existsSync(root) ? readdirSync(root).sort() : []) {
    add(slug, null, join(root, slug), E.REPO_DRIVER_LOCK);
    for (const batch of [null, ...namedBatches(join(root, slug))]) add(slug, batch, batch ? join(root, slug, E.BATCHES_DIR, batch) : join(root, slug));
  }
  return out;
}

// The update runs from any shell, perhaps one that worked another repo's batch, so the restarted
// driver keeps none of its per-repo values: the repo's own config and queue decide them, as they do
// for the supervisor's driver. An inherited DESK_DEFAULT_BRANCH would have it watch another base. Like the
// supervisor's, it runs gh through desk's gh wrapper, with the background role (gh-calls.mjs).
export function driverEnv(env = process.env) {
  const out = E.childRepoEnv(null, { env });
  out.PATH = ghCallPath(out.PATH);
  out.DESK_GH_ROLE = 'background';
  return out;
}

// Whether the batch's queue is handed over to the supervisor, whose one driver merges for it.
const supervised = (queue) => { try { return JSON.parse(readFileSync(queue, 'utf8')).supervised === true; } catch { return false; } };

// Whether a driver's child is its pause between loops (merge-driver-lib.sh): pause_for's sleep, or
// mirror_slice's wait on the GitHub mirror. Any other mirror.mjs command runs mid-loop.
const MIRROR_WAIT = /^(?:\S*\/)?node (?:.*\/)?mirror\.mjs wait /;
const isPause = (p) => p.comm === 'sleep' || MIRROR_WAIT.test(p.args);

// One line saying what became of a running driver. `queue`, where given, is the queue it is started on
// again; a named batch's is otherwise that batch's, the standing batch's the repo's own. It reads a
// fresh ps: a partial list could miss its tickets, so a ps that fails leaves it running. The repo's one
// driver, or a handed-over batch's driver with no deps, is started again as the repo's one driver; a
// named batch's so is stopped, and the repo's one driver takes the batch on, started here when none runs.
export function restartDriver({ slug, batch = null, dir, pid, queue = null }) {
  const who = batch ? `${slug} batch ${batch}` : slug;
  const name = `merge driver for ${who} (pid ${pid})`;
  let ps;
  try { ps = processes(); } catch (e) { return `${name}: left running on the old code, ${e.message}`; }
  const me = ps.find((p) => p.pid === pid);
  const args = me && driverArgs(me.args);
  if (!args) return `${name}: left running on the old code, its command line names no tickets to start it again with`;
  const asRepo = args.all || (!args.deps.length && supervised(queue ?? E.batchPaths(slug, batch).queue));
  const kids = ps.filter((p) => p.ppid === pid);
  if (!kids.length || !kids.every(isPause)) {
    return `${name}: left running on the old code, it is mid-loop and may be merging; a supervisor tick moves it to the new code once it waits between loops`;
  }
  const root = E.repoDirs(slug).root;
  if (!root || !existsSync(root)) return `${name}: left running on the old code, ${slug} has no §2 Primary repo root here to start it from`;
  // The driver stops on TERM in its pause; its sleep or mirror wait is stopped too.
  for (const p of [pid, ...kids.map((k) => k.pid)]) { try { process.kill(p, 'SIGTERM'); } catch { /* gone */ } }
  if (!waitFor(() => !alive(pid) && lockPid(dir, args.all ? E.REPO_DRIVER_LOCK : BATCH_LOCK) !== pid)) return `${name}: did not stop within ${WAIT_MS / 1000}s of SIGTERM, so it was not started again`;
  if (asRepo) return restartRepo({ slug, batch, dir, pid, queue, args, root, name });
  const env = { ...driverEnv(), DESK_REPO_DIR: root, DESK_AUTOPILOT_STATE: dir };
  // A named batch's driver acts on that batch's queue, and reads its base as the batch does.
  if (batch) Object.assign(env, { DESK_BATCH: batch, DESK_QUEUE: E.batchPaths(slug, batch).queue });
  if (queue) env.DESK_QUEUE = queue;
  const argv = ['--tickets', args.tickets.join(' '), ...(args.deps.length ? ['--deps', args.deps.join(' ')] : []), '--log'];
  const now = startDriver({ argv, env, root, dir, lock: BATCH_LOCK, pid });
  if (typeof now === 'string') return `${name}: stopped, but could not be started again: ${now}`;
  return now
    ? `merge driver for ${who}: restarted on the new code (pid ${pid} -> ${now}) for ${args.tickets.join(' ')}`
    : `${name}: stopped and started again, but no new driver holds the lock yet; see ${join(dir, 'merge-driver.log')}`;
}

// Starts a driver detached, logging to <dir>/merge-driver.log, and waits for a new pid in its lock.
// -> that pid, null when none holds it in time, or the error that stopped the start.
function startDriver({ argv, env, root, dir, lock, pid }) {
  let fd;
  try {
    mkdirSync(dir, { recursive: true });
    fd = openSync(join(dir, 'merge-driver.log'), 'a');
    const child = spawn(E.installedDriver(HERE), argv, { cwd: root, env, detached: true, stdio: ['ignore', fd, fd] });
    child.on('error', () => {});
    child.unref();
  } catch (e) { return e.message; }
  finally { if (fd !== undefined) closeSync(fd); }
  const now = waitFor(() => { const p = lockPid(dir, lock); return Boolean(p && p !== pid && alive(p)); }) ? lockPid(dir, lock) : null;
  // It writes its version just after its pid, so what reads the lock next reads it as current.
  if (now) waitFor(() => Boolean(lockVersion(dir, lock)) || lockPid(dir, lock) !== now);
  return now;
}

// The stopped driver's place taken by the repo's one driver, which holds the repo's lock under the
// standing batch's state: the same driver started again, or one that also merges for a batch whose own
// driver stopped. A driver that named its batch or state explicitly (DESK_BATCH, DESK_AUTOPILOT_STATE,
// DESK_QUEUE) is started on that one again.
function restartRepo({ slug, batch, dir, pid, queue, args, root, name }) {
  const own = E.batchPaths(slug);
  const at = args.all || !batch ? dir : own.state;
  const env = { ...driverEnv(), DESK_REPO_DIR: root };
  if (at !== own.state) env.DESK_AUTOPILOT_STATE = at;
  if (args.all && batch) env.DESK_BATCH = batch;
  if (queue && queue !== own.queue && (args.all || !batch)) env.DESK_QUEUE = queue;
  const running = lockPid(at, E.REPO_DRIVER_LOCK);
  if (running && running !== pid && alive(running)) return `${name}: stopped, and the repo's one driver (pid ${running}) merges for its batch from its next sweep`;
  const now = startDriver({ argv: ['--all-batches', '--log'], env, root, dir: at, lock: E.REPO_DRIVER_LOCK, pid });
  if (typeof now === 'string') return `${name}: stopped, but the repo's one driver could not be started: ${now}`;
  return now
    ? `merge driver for ${slug}: restarted on the new code (pid ${pid} -> ${now}), as the repo's one driver for all its batches`
    : `${name}: stopped and the repo's one driver started, but it holds no lock yet; see ${join(at, 'merge-driver.log')}`;
}

// ---- supervisor agents -----------------------------------------------------------------------
const AGENT = /^com\.desk-skills\.supervisor\.(.+)\.plist$/;
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
export function readPlist(text) {
  const str = (k) => { const m = new RegExp(`<key>${k}</key>\\s*<string>([^<]*)</string>`).exec(text); return m ? unxml(m[1]) : null; };
  const env = {};
  const dict = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(text)?.[1] ?? '';
  for (const [, k, v] of dict.matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)) env[unxml(k)] = unxml(v);
  const every = Number(/<key>StartInterval<\/key>\s*<integer>(\d+)<\/integer>/.exec(text)?.[1]) || null;
  return { label: str('Label'), cwd: str('WorkingDirectory'), env, every };
}
// A supervisor's service and timer units, as supervisor.mjs writes them: { cwd, env, every }.
const unquote = (s) => s.replace(/\\(.)/g, '$1').replace(/%%/g, '%');
export function readUnit(service, timer = '') {
  const cwd = /^WorkingDirectory=(.*)$/m.exec(service)?.[1];
  const env = {};
  for (const [, v] of service.matchAll(/^Environment="((?:[^"\\]|\\.)*)"$/gm)) {
    const kv = unquote(v);
    env[kv.slice(0, kv.indexOf('='))] = kv.slice(kv.indexOf('=') + 1);
  }
  const every = Number(/^OnUnitActiveSec=(\d+)s$/m.exec(timer)?.[1]) || null;
  return { cwd: cwd == null ? null : unquote(cwd), env, every };
}
// The desk version a repo's agent was loaded at, or null with none recorded. The plist or service is
// only written as the agent reloads, so this is what launchd or systemd runs next, whatever a pass
// still going started on.
export function agentVersion(slug) {
  try {
    if (backend() === 'systemd') return readUnit(readFileSync(unitPath(slug, 'service'), 'utf8')).env.DESK_AGENT_VERSION ?? null;
    return readPlist(readFileSync(plistPath(slug), 'utf8')).env.DESK_AGENT_VERSION ?? null;
  } catch { return null; }
}

// One line per loaded agent, rewritten through `supervisor.mjs install --reload` from its own working
// directory and environment, so its plist or service names this node. An agent not loaded (a timer
// not active) is not running.
const UNIT = /^(com\.desk-skills\.supervisor\..+)\.service$/;
function loadedAgents(dir, units) {
  const found = [];
  if (backend() === 'systemd') {
    for (const f of existsSync(units) ? readdirSync(units).sort() : []) {
      const label = UNIT.exec(f)?.[1];
      if (!label || !agentLoaded(label)) continue;
      const timer = join(units, `${label}.timer`);
      found.push({ label, ...readUnit(readFileSync(join(units, f), 'utf8'), existsSync(timer) ? readFileSync(timer, 'utf8') : '') });
    }
    return found;
  }
  for (const f of existsSync(dir) ? readdirSync(dir).sort() : []) {
    if (!AGENT.test(f)) continue;
    const p = readPlist(readFileSync(join(dir, f), 'utf8'));
    const label = p.label ?? f.replace(/\.plist$/, '');
    if (!agentLoaded(label)) continue;
    found.push({ ...p, label });
  }
  return found;
}
const agentLoaded = (label) => (backend() === 'systemd'
  ? systemctl('is-active', '--quiet', `${label}.timer`).status === 0
  : spawnSync('launchctl', ['print', `${launchdDomain()}/${label}`]).status === 0);
// The repo's name as desk-q shows it: owner/name where another configured repo shares its name.
// configuredRepos reads an unreadable config by its slug rather than throwing, so one cannot stop this.
const repoWord = (slug) => E.namesAmong(E.configuredRepos().map((r) => r.slug))(slug);
// install.sh counts each `could not be reloaded` line as a warning.
function reloadAgents(dir, units) {
  const lines = [];
  for (const { label, ...p } of loadedAgents(dir, units)) {
    if (!p.cwd || !existsSync(p.cwd)) { lines.push(`supervisor ${label}: not reloaded, its working directory ${p.cwd ?? '(none)'} is gone`); continue; }
    const env = { ...process.env, ...p.env, PATH: process.env.PATH };
    const r = spawnSync(process.execPath, [join(HERE, 'supervisor.mjs'), 'install', '--reload', ...(p.every ? ['--interval', String(p.every)] : [])], { cwd: p.cwd, env, encoding: 'utf8' });
    if (r.status === 0) { lines.push(`supervisor ${label}: rewritten with node ${process.execPath} and reloaded`); continue; }
    const why = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').pop();
    const off = agentLoaded(label) ? ''
      : `. It is off now, so no passes run. Turn it back on: desk-q ${repoWord(label.slice(supervisorLabel('').length))} supervisor on`;
    lines.push(`supervisor ${label}: could not be reloaded: ${off ? why.replace(/\.$/, '') : why}${off}`);
  }
  return lines;
}

export function restart({ stateRoot = join(E.HOME, '.desk-autopilot'), agents = AGENTS, units = unitDir() } = {}) {
  // A fresh ps for each driver: restarting the one before can take seconds, in which this one wakes.
  const lines = [...runningDrivers(stateRoot).map((d) => restartDriver(d)), ...reloadAgents(agents, units)];
  return lines.length ? lines : ['nothing to restart: no merge driver or supervisor agent is running'];
}

const usage = () => { console.error('usage: installed.mjs record <checkout> [<release dir>] | version | running | restart | prune | rollback'); process.exit(2); };
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  record(arg, rel) {
    if (!arg) usage();
    const { v, move, why } = record(arg, rel ?? null);
    console.log(`${v.commit}${v.dirty ? ' (with uncommitted changes)' : ''}${v.dirty === null ? ' (not a git checkout)' : ''}`);
    if (why) console.error(`installed: ${why}`);
    // Not awaited: release-watch.mjs imports this module, which must finish evaluating first.
    if (move) recordMove(move).catch((e) => console.error(`installed: the release ${move.from.slice(0, 12)} -> ${move.to.slice(0, 12)} was not recorded for the release watch: ${e.message}`)); // cut-ok: a sha
  },
  version() { const v = readInstalled(); if (v) console.log(v.commit); },
  running() { const v = runningVersion(); if (v) console.log(v); },
  restart() { for (const l of restart()) console.log(l); },
  prune() { for (const l of pruneReleases()) console.log(l); },
  rollback() { const r = rollback(); console.log(r.line); if (!r.ok) process.exit(1); },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(...args);
  } catch (e) { console.error(`installed: ${e.message}`); process.exit(1); }
}
