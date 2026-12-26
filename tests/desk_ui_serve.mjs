// `desk-ui.mjs serve` in a process of its own, with the node flags and environment launchd gives it, over
// one of desk_q_setup.mjs's worlds, for the suites that measure the service itself: serveUi(world) answers
// { port, origin, pid, signed, get(path), ended(), err(), stop() }, `signed` the headers of a window signed
// in, `ended` its exit code or signal (null while it runs) and `err` what it has written to stderr. A
// server that does not start ends the suite. It is killed when the suite exits.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './desk_q_env.mjs';
import { call, freePort } from './local-http.mjs';
import { JOB } from '../desk/bin/desk-ui.mjs';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-ui.mjs');
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
// The job's own setting that gives freed blocks of several MB back to the system is macOS's alone. On Linux,
// where only the suites run the server, glibc keeps them unless its threshold for mapping a block by itself
// is fixed, and keeps a pool of freed memory for every thread unless told how many. Without these a suite
// there measures glibc's pools, not what the server holds.
const GLIBC = process.platform === 'linux' ? { MALLOC_MMAP_THRESHOLD_: '131072', MALLOC_ARENA_MAX: '2' } : {};

export async function serveUi(W) {
  for (const [cli, says] of [['claude', '[]'], ['codex', ''], ['gh', '[]'], ['opencode', '']]) writeFileSync(join(W.T, 'bin', cli), `#!/bin/sh\necho '${says}'\n`, { mode: 0o755 });
  const port = await freePort(), origin = `http://127.0.0.1:${port}`, token = `tok${'e5'.repeat(30)}`;
  writeFileSync(join(W.env.DESK_CONFIG_ROOT, 'ui-token'), `${token}\n`, { mode: 0o600 });
  const child = spawn(process.execPath, [...JOB.nodeArgs, SERVER, 'serve'], { env: cleanEnv({ ...W.env, ...JOB.vars, ...GLIBC, DESK_UI_TEST_PORT: String(port) }), cwd: W.T, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '', ended = null;
  child.stderr.on('data', (d) => { err += d; });
  child.on('close', (code, signal) => { ended = signal ?? code; });
  process.on('exit', () => { try { child.kill('SIGKILL'); } catch { /* gone */ } });
  let ex = null;
  for (let i = 0; i < 200 && !ex && ended === null; i++) {
    ex = await call(port, 'POST', '/api/auth/exchange', { headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) }).catch(() => null);
    if (!ex) await sleep(100);
  }
  if (ex?.status !== 200) { console.log(`FAIL the server did not start: ${ended} ${err.slice(-2000)}`); process.exit(1); }
  const signed = { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
  return {
    port, origin, pid: child.pid, signed, ended: () => ended, err: () => err,
    // desk-q's own read of the listing carries the token file's token.
    get: (path) => call(port, 'GET', path, { headers: path === '/api/model' ? { Authorization: `Bearer ${token}` } : signed }),
    async stop() {
      child.kill('SIGTERM');
      for (let i = 0; i < 100 && ended === null; i++) await sleep(100);
    },
  };
}
