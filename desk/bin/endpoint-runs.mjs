// The live workers on an endpoint model, one file each in <desk home>/endpoint-runs, which
// worker-endpoint.mjs writes when it starts claude and removes when claude ends:
//   { pid, config_dir, ticket, session, at }
// Each such worker runs claude on a config folder of its own that no Claude login names, so the agent
// registry and the transcript readers (claude-logins.mjs) read these folders beside the logins'. A file
// whose process is gone (a crash, a reboot) names no live folder and is removed when next read.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deskHome } from './desk-env.mjs';
import { alive } from './dir-lock.mjs';

export const runsDir = (home = deskHome()) => join(home, 'endpoint-runs');
const safe = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '-');

// Records a run.  -> the file's path, for removeRun
export function writeRun({ pid = process.pid, configDir, ticket, session, slug = '', now = new Date() }, dir = runsDir()) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${safe(slug ? `${slug}-${ticket}` : ticket)}.${safe(session)}.${pid}.json`);
  writeFileSync(path, `${JSON.stringify({ pid, config_dir: configDir, ticket, session, at: now.toISOString() })}\n`);
  return path;
}

export const removeRun = (path) => rmSync(path, { force: true });

// The config folders of the runs whose process still runs.  -> [dir]
export function liveEndpointDirs(dir = runsDir(), isAlive = alive) {
  let names = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const n of names) {
    const path = join(dir, n);
    let r = null;
    try { r = JSON.parse(readFileSync(path, 'utf8')); } catch { /* torn: read again next time */ continue; }
    if (!Number.isInteger(r?.pid) || typeof r.config_dir !== 'string') continue;
    if (!isAlive(r.pid)) { removeRun(path); continue; }
    if (!out.includes(r.config_dir)) out.push(r.config_dir);
  }
  return out;
}
