// The sandbox a Codex patch's pre-push checks run in, set up and proved before they run (pass.mjs
// publishCodexPatch). The checks run code the patch can change, so they run back inside Codex's sandbox
// (checksSandbox, under checksProfile: no network, writes only to the worktree, the system temporary
// folders, this run's own empty HOME and TMPDIR, and the test lock's folder) and in checksEnv, never with
// the pass's environment, HOME or git and gh sign-ins.
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checksEnv, checksProfile, checksSandbox, probeCommand, probeFault } from '../codex-publish.mjs';

const realOr = (p) => { try { return realpathSync(p); } catch { return p; } };
const lastOf = (out) => String(out ?? '').trim().split('\n').pop() || null;

// `key` the ticket, `wt` its worktree, `state` the batch's state folder, `paths` the desk folders the
// checks read (DESK_HOME, DESK_CONFIG_ROOT, DESK_SKILLS_DIR), `run` the pass's shOut.
//   -> { none: true } on a platform Codex has no sandbox command for,
//      { fault, version } when the probe shows the sandbox does not apply its limits,
//      else { box(command) -> { bin, args }, env }
export function checksBox({ key, wt, state, paths, run, platform = process.platform }) {
  const dir = join(state, 'codex-checks');
  const runDir = join(dir, `${key}.run`);
  rmSync(runDir, { recursive: true, force: true });
  const home = join(runDir, 'home');
  const tmp = join(runDir, 'tmp');
  // This run's own, as another's checks may run meanwhile, and outside `runDir`, where the checks could write it.
  const codexHome = join(dir, `${key}.codex-home`);
  for (const d of [home, tmp, codexHome]) mkdirSync(d, { recursive: true });
  const lockDir = process.env.DESK_LOCK_DIR || '/tmp';
  writeFileSync(join(codexHome, 'config.toml'), checksProfile([realOr(runDir), realOr(lockDir)]));
  const box = (command) => checksSandbox({ command, wt, platform });
  if (!box([])) return { none: true };
  const env = checksEnv(process.env, { home, tmp, ghDir: join(home, '.config', 'gh'),
    paths: { ...paths, DESK_LOCK_DIR: lockDir, CODEX_HOME: codexHome } });
  // Before the checks, a probe proves the sandbox applies those limits: a codex whose sandbox command
  // cannot parks naming its version, and nothing runs unsandboxed. Its allowed write goes to HOME, which
  // only the profile's own entries make writable (:workspace already allows TMPDIR).
  const allowed = join(home, 'probe-allowed');
  const denied = join(dir, `${key}.probe-escaped`);
  rmSync(denied, { force: true });
  const probe = box(probeCommand(allowed, denied));
  const tried = run(probe.bin, probe.args, { cwd: wt, timeout: 60 * 1000, env });
  const fault = probeFault({ ran: tried.ok, out: tried.out, wrote: existsSync(allowed), escaped: existsSync(denied) });
  for (const f of [allowed, denied]) rmSync(f, { force: true });
  if (!fault) return { box, env };
  const v = run('codex', ['--version'], { timeout: 30 * 1000, env });
  return { fault, version: v.ok ? lastOf(v.out) : null };
}
