// The GitHub mirror's service: one per computer, whatever repos it has, launchd's KeepAlive agent on
// macOS or a systemd user service with Restart=always on Linux, running `mirror.mjs run`. run-by.mjs
// ensure installs it beside a repo's supervisor; the daemon itself stays idle while the machine
// profile's `github-mirror` row is off, so installing it turns nothing on.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from '../desk-env.mjs';
import { AGENTS, plist, unitDir, unitQuote } from '../installed.mjs';
import { backend, launchdDomain, systemctl } from '../run-by.mjs';
import { mirrorRoot } from './store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const MIRROR_LABEL = 'com.desk-skills.github-mirror';
export const mirrorPlistPath = () => join(AGENTS, `${MIRROR_LABEL}.plist`);
export const mirrorUnitPath = () => join(unitDir(), `${MIRROR_LABEL}.service`);
// What an install passes on to the daemon, so it reads the same config, scripts and store.
const PASS_ON = ['DESK_HOME', 'DESK_CONFIG_ROOT', 'DESK_MACHINE', 'DESK_MIRROR_DIR'];
// launchd starts a daemon that exited again no sooner than this.
const THROTTLE_S = 30;

// The daemon's command, environment and log. Loaded from a release folder, it runs through
// ~/.claude/desk/bin, so a restart loads the release current then.
export function serviceJob(env = process.env) {
  const bin = E.runBin() === dirname(HERE) ? E.binDir() : dirname(HERE);
  const vars = { PATH: env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin' };
  for (const k of PASS_ON) if (env[k]) vars[k] = env[k];
  return { script: join(bin, 'mirror', 'mirror.mjs'), env: vars, log: join(mirrorRoot(env), 'mirror.log') };
}

export const launchdJob = (job) => ({
  Label: MIRROR_LABEL,
  ProgramArguments: [process.execPath, job.script, 'run'],
  EnvironmentVariables: job.env,
  RunAtLoad: true,
  KeepAlive: true,
  ThrottleInterval: THROTTLE_S,
  StandardOutPath: job.log,
  StandardErrorPath: job.log,
});

export const systemdUnit = (job) => ['[Unit]', 'Description=desk-skills GitHub mirror', 'StartLimitIntervalSec=0', '', '[Service]', 'Type=simple',
  `ExecStart=${[process.execPath, job.script].map(unitQuote).join(' ')} run`,
  ...Object.entries(job.env).map(([k, v]) => `Environment=${unitQuote(`${k}=${v}`)}`),
  `StandardOutput=append:${job.log.replace(/%/g, '%%')}`, `StandardError=append:${job.log.replace(/%/g, '%%')}`,
  'Restart=always', `RestartSec=${THROTTLE_S}`, '', '[Install]', 'WantedBy=default.target', ''].join('\n');

const launchctl = (...args) => spawnSync('launchctl', args, { encoding: 'utf8' });
export function serviceLoaded() {
  if (backend() === 'systemd') return systemctl('is-active', '--quiet', `${MIRROR_LABEL}.service`).status === 0;
  return launchctl('print', `${launchdDomain()}/${MIRROR_LABEL}`).status === 0;
}

// Installs the service, or leaves one installed with the same definition and loaded as it is.
//   -> { ok, installed, line } | { ok: false, error }
export function install() {
  if (!backend()) return { ok: false, error: 'the GitHub mirror service needs macOS launchd or Linux systemd' };
  const job = serviceJob();
  mkdirSync(dirname(job.log), { recursive: true });
  if (backend() === 'systemd') {
    const file = mirrorUnitPath(), text = systemdUnit(job);
    const same = existsSync(file) && readFileSync(file, 'utf8') === text;
    if (same && serviceLoaded()) return { ok: true, installed: false, line: `${MIRROR_LABEL} is already installed and running, unchanged` };
    mkdirSync(unitDir(), { recursive: true });
    writeFileSync(file, text);
    let r = systemctl('daemon-reload');
    if (r.status !== 0) return { ok: false, error: `systemctl --user daemon-reload failed: ${(r.stderr || r.stdout || '').trim()}` };
    systemctl('reset-failed', `${MIRROR_LABEL}.service`);
    r = systemctl('enable', `${MIRROR_LABEL}.service`);
    if (r.status === 0) r = systemctl('restart', `${MIRROR_LABEL}.service`);
    if (r.status !== 0) return { ok: false, error: `systemctl --user enable/restart ${MIRROR_LABEL}.service failed: ${(r.stderr || r.stdout || '').trim()}` };
    return { ok: true, installed: true, line: `installed ${MIRROR_LABEL}; log ${job.log}` };
  }
  const file = mirrorPlistPath(), text = plist(launchdJob(job));
  const loaded = serviceLoaded();
  if (loaded && existsSync(file) && readFileSync(file, 'utf8') === text) return { ok: true, installed: false, line: `${MIRROR_LABEL} is already installed and loaded, unchanged` };
  mkdirSync(AGENTS, { recursive: true });
  if (loaded) launchctl('bootout', `${launchdDomain()}/${MIRROR_LABEL}`);
  writeFileSync(file, text);
  const r = launchctl('bootstrap', launchdDomain(), file);
  if (r.status !== 0) return { ok: false, error: `launchctl bootstrap ${launchdDomain()} ${file} failed: ${(r.stderr || r.stdout || '').trim()}` };
  return { ok: true, installed: true, line: `installed ${MIRROR_LABEL}; log ${job.log}` };
}

//   -> { ok, line } | { ok: false, error }
export function uninstall() {
  if (backend() === 'systemd') {
    const had = existsSync(mirrorUnitPath());
    if (had) systemctl('disable', '--now', `${MIRROR_LABEL}.service`);
    rmSync(mirrorUnitPath(), { force: true });
    if (had) systemctl('daemon-reload');
    return { ok: true, line: had ? `removed ${MIRROR_LABEL}` : `${MIRROR_LABEL} was not installed` };
  }
  const had = existsSync(mirrorPlistPath());
  if (serviceLoaded()) {
    const r = launchctl('bootout', `${launchdDomain()}/${MIRROR_LABEL}`);
    if (r.status !== 0) return { ok: false, error: `launchctl bootout ${launchdDomain()}/${MIRROR_LABEL} failed: ${(r.stderr || r.stdout || '').trim()}` };
  }
  rmSync(mirrorPlistPath(), { force: true });
  return { ok: true, line: had ? `removed ${MIRROR_LABEL}` : `${MIRROR_LABEL} was not installed` };
}
