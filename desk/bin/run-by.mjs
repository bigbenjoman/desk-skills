#!/usr/bin/env node
// Who runs this repo's batches once Stage 3 has asked: config §3b "Batches run by", `supervisor`
// (launchd on macOS, or a systemd user timer on Linux, runs the passes and the merge driver,
// supervisor.mjs) or `session` (this session, through /loop). Unset, Stage 4 hands the batch to the
// supervisor where one can run here, so no session spends turns polling it, and runs it in the session elsewhere.
// Run it from inside the repo, as supervisor.mjs is. Each command prints one JSON object.
//   node run-by.mjs offer     /desk-setup §3b: on macOS, or Linux where systemctl --user answers,
//                             {ask: true, recommended, options}; elsewhere {ask: false, value:
//                             'session', line}, the value to record and why
//   node run-by.mjs ensure    the supervisor installed and loaded for this repo, installing it if not,
//                             and rewriting a loaded one whose PATH names a release folder (`rewritten`):
//                             {ok, installed, error, retry, mirror}, `mirror` the install of the
//                             computer's one GitHub mirror service once the supervisor is ok
//                             (DESK_MIRROR_MJS stands in for its script). Exit 0 when ok, 11 otherwise
//   node run-by.mjs stage4    Stage 4: {by: 'supervisor' | 'session', note, installed, error, retry}.
//                             At `supervisor`, or unset where a supervisor can run, a missing or unloaded
//                             supervisor is installed without asking (the row, or its default, is the
//                             consent); an install that fails runs the batch in the session and exits 11
//                             with the error and the command to retry
// The supervisor runner, its status reader and turnOn are desk-q's too (`desk-q <repo> supervisor`).
// DESK_SUPERVISOR_MJS and DESK_PLATFORM stand in for the script and the platform in tests.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { runOnce } from './build-memo.mjs';
import { plistPath, readPlist, readUnit, unitPath } from './installed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const supervisorMjs = () => process.env.DESK_SUPERVISOR_MJS || join(HERE, 'supervisor.mjs');
export const platform = () => process.env.DESK_PLATFORM || process.platform;
const ROW = () => E.CONFIG_ROWS['batches-run-by'].row;
export const VALUES = ['supervisor', 'session'];
export const NO_LAUNCHD = 'the supervisor needs macOS launchd or Linux systemd, so batches run in the session on this computer';
export const NO_SYSTEMD = 'systemctl --user does not answer here (on WSL, set systemd=true under [boot] in /etc/wsl.conf), so batches run in the session on this computer';
const RETRY = 'node ~/.claude/desk/bin/supervisor.mjs install';

// What runs the supervisor here: launchd on macOS, a systemd user timer on Linux, else nothing.
export const backend = () => ({ darwin: 'launchd', linux: 'systemd' })[platform()] ?? null;
// Whether this computer's systemd user manager answers (WSL without systemd=true does not).
export const systemdReady = () => runOnce('systemctl', ['--user', 'show-environment']).status === 0;
const ready = () => (backend() === 'systemd' ? (systemdReady() ? null : NO_SYSTEMD) : backend() ? null : NO_LAUNCHD);
// Whether a supervisor can run on this computer at all.
export const canSupervise = () => !ready();

// The repo's agent: its label (the systemd units' names add .service and .timer), launchd's domain, and
// whether it is loaded. supervisor.mjs installs under this label and desk-q reads it once per refresh.
export const supervisorLabel = (slug) => `com.desk-skills.supervisor.${slug}`;
export const launchdDomain = () => `gui/${process.getuid()}`;
export const launchctl = (...args) => spawnSync('launchctl', args, { encoding: 'utf8' });
// Whether launchd has the job `label` loaded for this user.
export const agentLoaded = (label) => launchctl('print', `${launchdDomain()}/${label}`).status === 0;
// Unloads the job `label` and removes its plist `file`. -> { ok: true, removed } (removed: there was
// one to remove) | { ok: false, error } when launchd would not unload it, with the plist left in place.
export function unloadAgent(label, file) {
  const was = agentLoaded(label);
  if (was) {
    const r = launchctl('bootout', `${launchdDomain()}/${label}`);
    if (r.status !== 0) return { ok: false, error: `launchctl bootout ${launchdDomain()}/${label} failed: ${(r.stderr || r.stdout || '').trim()}` };
  }
  const had = existsSync(file);
  rmSync(file, { force: true });
  return { ok: true, removed: was || had };
}
// The plist of a long-running desk job (desk-ui's server, desk-ptyd's daemon): `script` serve, in
// desk's bin, started at load and kept alive, stdout and stderr to `log`. Loaded from a release folder,
// the job runs through ~/.claude/desk/bin, so its next start loads the current release.
export function agentPlist(label, { script, log }) {
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin' };
  for (const k of ['DESK_HOME', 'DESK_CONFIG_ROOT']) if (process.env[k]) env[k] = process.env[k];
  const dir = E.runBin() === HERE ? E.binDir() : HERE;
  return plist({ Label: label, ProgramArguments: [process.execPath, join(dir, script), 'serve'], EnvironmentVariables: env,
    RunAtLoad: true, KeepAlive: true, ThrottleInterval: 5, StandardOutPath: log, StandardErrorPath: log });
}
// Writes agentPlist's job to `file` and bootstraps it. The caller unloads any job of that label first.
// -> { ok: true } | { ok: false, error }.
export function loadAgent(label, file, opts) {
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(dirname(opts.log), { recursive: true });
  writeFileSync(file, agentPlist(label, opts));
  const r = launchctl('bootstrap', launchdDomain(), file);
  return r.status === 0 ? { ok: true } : { ok: false, error: `launchctl bootstrap ${launchdDomain()} ${file} failed: ${(r.stderr || r.stdout || '').trim()}` };
}
// A launchd job as plist XML: what supervisor.mjs and desk-ui.mjs write to ~/Library/LaunchAgents.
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
export const systemctl = (...args) => spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' });
// `exit` is a loaded agent's last run's exit, as { code, why } with launchctl's name for the code
// where it prints one (systemd's Result), when that was not 0 and the agent is not running now; otherwise null.
// Each read is runOnce's, so a build of a desk-q view asks once per label.
export function supervisorAgent(slug) {
  if (backend() === 'systemd') {
    const ask = (...args) => runOnce('systemctl', ['--user', ...args]);
    if (ask('is-active', '--quiet', `${supervisorLabel(slug)}.timer`).status !== 0) return { loaded: false, exit: null };
    const show = ask('show', `${supervisorLabel(slug)}.service`, '-p', 'ActiveState', '-p', 'Result', '-p', 'ExecMainStatus');
    const p = Object.fromEntries(String(show.stdout ?? '').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    const failed = p.Result && p.Result !== 'success' && p.ActiveState !== 'activating';
    return { loaded: true, exit: failed ? { code: Number(p.ExecMainStatus) || 1, why: p.Result } : null };
  }
  const r = runOnce('launchctl', ['print', `${launchdDomain()}/${supervisorLabel(slug)}`]);
  if (r.status !== 0) return { loaded: false, exit: null };
  const out = r.stdout ?? '';
  const m = /^\s*last exit code = (-?\d+)(?::\s*(.*\S))?/m.exec(out);
  const failed = m && Number(m[1]) !== 0 && !/^\s*state = running\b/m.test(out);
  return { loaded: true, exit: failed ? { code: Number(m[1]), why: m[2] ?? null } : null };
}
export const supervisorLoaded = (slug) => supervisorAgent(slug).loaded;

// The row as written: `supervisor` or `session`, with a note when it was unset or unreadable. Unset reads
// as `session` here, `unset` saying so; runByValue gives what an unset row means.
//   -> { value, note, unset }
export function runBySetting(raw = E.configValue('batches-run-by')) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (VALUES.includes(v)) return { value: v, note: null, unset: false };
  if (v === '') return { value: 'session', note: `config §3b "${ROW()}" is not set, so this batch runs in this session; /desk-setup can set it`, unset: true };
  return { value: 'session', note: `config §3b "${ROW()}" is "${raw}" — want \`supervisor\` or \`session\`; read as session`, unset: false };
}
// Who runs this repo's batches by the row: an unset row is `supervisor` where one can run here, else `session`.
export const runByValue = (raw) => { const s = runBySetting(raw); return s.unset && canSupervise() ? 'supervisor' : s.value; };

// supervisor.mjs <sub> <args>, in `cwd` with `env` (this process's when unset): its lines, without
// their `supervisor: ` prefix.  -> { code, out: [line], err }
export function supervisorRun(sub, args = [], { cwd, env } = {}) {
  const p = spawnSync(process.execPath, [supervisorMjs(), sub, ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: p.status, out: supervisorSaid(p.stdout), err: supervisorSaid(p.stderr).join(' ') || p.error?.message || `exited ${p.status ?? p.signal}` };
}

// supervisor.mjs's output as lines, without their `supervisor: ` prefix.
export const supervisorSaid = (s) => String(s ?? '').trim().split('\n').filter(Boolean).map((l) => l.replace(/^supervisor: /, ''));

// The agent's state from `supervisor.mjs status`: 'loaded', 'installed' (not loaded) or 'none', its
// interval, and the log's last line. null, with the error, when status printed no agent line.
//   -> { state, every, last } | { state: null, err }
export function supervisorState(run = supervisorRun) {
  const s = run('status');
  const agent = s.out.find((l) => l.startsWith('agent: '));
  if (!agent) return { state: null, err: s.err };
  const m = /installed \(every (\S+?)s\), (loaded|not loaded)/.exec(agent);
  const at = s.out.findIndex((l) => l.startsWith('log: '));
  return { state: !m ? 'none' : m[2] === 'loaded' ? 'loaded' : 'installed', every: m?.[1] ?? null, last: at < 0 || at === s.out.length - 1 ? null : s.out.at(-1).trim() };
}

// Install's arguments for an agent in state `was`: one already installed keeps its interval, and with none
// installed supervisor.mjs install picks it (the one last removed, else the default).
export const installArgs = (was) => (/^\d+$/.test(was.every ?? '') ? ['--interval', was.every] : []);
// Whether an install that exited `code` leaves an agent file to take away: a failed load can leave a new
// one behind, and with none before, it goes again.
export const undoInstall = (was, code) => code !== 0 && was.state !== 'installed';

// Install an agent that is not loaded, by installArgs and undoInstall.  -> install's { code, out, err }
export function turnOn(was, run = supervisorRun) {
  const s = run('install', installArgs(was));
  if (undoInstall(was, s.code)) run('uninstall');
  return s;
}

const retryIn = () => { try { return `${RETRY} (run in ${E.repoRoot()})`; } catch { return `${RETRY} (run inside the repo)`; } };

// The GitHub mirror's service, one per computer (mirror/service.mjs), installed by `mirror.mjs install`
// as a child, as the supervisor is. -> { ok, installed, line } | { ok: false, error }
export const mirrorMjs = () => process.env.DESK_MIRROR_MJS || join(HERE, 'mirror', 'mirror.mjs');
export function mirrorInstall() {
  const p = spawnSync(process.execPath, [mirrorMjs(), 'install'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try { return JSON.parse(p.stdout); } catch { return { ok: false, error: String(p.stderr || p.error?.message || `exited ${p.status ?? p.signal}`).trim() }; }
}

// The supervisor, and beside it the mirror's service, which never fails the supervisor's answer:
// `mirror` says how its install went.
export function ensure() {
  const no = ready();
  if (no) return { ok: false, installed: false, error: no, retry: null };
  const r = ensureSupervisor();
  return r.ok ? { ...r, mirror: mirrorInstall() } : r;
}
// The repo's agent as its service or plist holds it ({cwd, env, every}) where its PATH names a release
// folder (E.namesRelease), which a reinstall renames or prunes; else null.
export function staleAgent(slug = null) {
  let p;
  try {
    const s = slug ?? E.repoSlug();
    p = backend() === 'systemd' ? readUnit(readFileSync(unitPath(s, 'service'), 'utf8')) : readPlist(readFileSync(plistPath(s), 'utf8'));
  } catch { return null; }
  return E.namesRelease(p.env.PATH) ? p : null;
}
function ensureSupervisor() {
  const was = supervisorState();
  if (was.state === 'loaded') {
    // A loaded agent whose PATH names a release folder is rewritten with its PATH through ~/.claude/desk/bin.
    const stale = staleAgent();
    if (!stale) return { ok: true, installed: false, error: null, retry: null };
    const r = supervisorRun('install', ['--reload', ...installArgs(was)],
      { cwd: stale.cwd || undefined, env: { ...process.env, ...stale.env, PATH: E.stablePath(stale.env.PATH) } });
    return r.code === 0 ? { ok: true, installed: false, rewritten: true, error: null, retry: null }
      : { ok: true, installed: false, rewritten: false, error: `its PATH names a release folder, and rewriting it failed: ${r.err}`, retry: retryIn() };
  }
  const i = turnOn(was);
  if (i.code !== 0) return { ok: false, installed: false, error: i.err, retry: retryIn() };
  if (supervisorState().state !== 'loaded') return { ok: false, installed: false, error: `installed, but ${backend()} has not loaded it: ${i.out.join(' ')}`, retry: retryIn() };
  return { ok: true, installed: true, error: null, retry: null };
}

export function stage4() {
  const { value, note, unset } = runBySetting();
  if (value === 'session' && !unset) return { by: 'session', note, installed: false, error: null, retry: null };
  const no = ready();
  const said = unset ? `config §3b "${ROW()}" is not set` : `config §3b "${ROW()}" is supervisor`;
  if (no) return { by: 'session', note: `${said}, but ${no}`, installed: false, error: null, retry: null };
  const r = ensure();
  if (!r.ok) return { by: 'session', note: null, installed: false, error: r.error, retry: r.retry };
  const lines = [unset ? `${said}, so the supervisor runs this batch where it can run; /desk-setup can set it` : null,
    r.installed ? 'the supervisor was not installed and loaded for this repo, so it was installed' : null].filter(Boolean);
  return { by: 'supervisor', note: lines.join('; ') || null, installed: r.installed, error: null, retry: null };
}

export function offer() {
  const no = ready();
  if (no) return { ask: false, value: 'session', line: `${ROW()}: session, because ${no}.` };
  return { ask: true, recommended: 'supervisor', options: VALUES };
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  const [cmd] = process.argv.slice(2);
  const out = { offer, ensure, stage4 }[cmd];
  if (!out) { console.error('usage: run-by.mjs offer | ensure | stage4'); process.exit(2); }
  try {
    const r = out();
    console.log(JSON.stringify(r));
    process.exitCode = r.ok === false || r.error ? 11 : 0;
  } catch (e) { console.error(`run-by: ${e.message}`); process.exit(11); }
}
