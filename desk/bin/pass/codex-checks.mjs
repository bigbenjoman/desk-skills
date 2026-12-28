// A Codex patch's pre-push checks (settledByChecks, for pass.mjs publishCodexPatch), and the sandbox they
// run in, set up and proved before they run (checksBox). The checks run code the patch can change, so
// they run back inside Codex's sandbox (checksSandbox, under checksProfile: no network, writes only to the worktree, the system temporary
// folders, this run's own empty HOME and TMPDIR, and the test lock's folder) and in checksEnv, never with
// the pass's environment, HOME or git and gh sign-ins.
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  checksEnv,
  checksProfile,
  checksSandbox,
  prePushFailure,
  prePushQuestion,
  probeCommand,
  probeFault,
  sandboxQuestion,
} from '../codex-publish.mjs';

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

// The passes a Codex patch's pre-push checks may be cut off for time on before it parks.
const CHECK_CUTOFFS = 3;

// The repo's pre-push checks on ticket `t`'s Codex patch, committed at `committed` in its worktree `wt`
// (pass.mjs publishCodexPatch), as desk-pr runs them before a push: the default branch's
// copy of the script, which the patch cannot have changed, run in the worktree, in the sandbox above.
// Takes the pass context (pass/ctx.mjs) first; `defer` is the pass's soft deadline's, `limit` its hard
// limit in ms (null: none), and `parkAgain(question, what)` parks the ticket and reports `what`.
//   -> true when it settled the ticket for this pass (parked, or left for the next one), false when the
//      checks passed or the repo has none, so the push may go on
export function settledByChecks({ E, DEFAULT_BRANCH, state, q, report, shOut: run }, { t, wt, committed, defer, limit, parkAgain }) {
  // The checks run in what is left of the pass, a minute kept for its own end, at most ten minutes:
  // with less than one left, or a run cut off, they wait for the next pass, which finds the commit
  // again (madeCommit) should this pass's record of it be lost.
  const room = () => Math.min(10 * 60 * 1000, limit ? limit - performance.now() - 60 * 1000 : Infinity);
  const started = room();
  const later = `${t.key}: its Codex patch is committed, but this pass has no time left for its pre-push checks: the next pass runs them`;
  if (started < 60 * 1000 || defer(`${t.key}'s Codex patch checks: it stays parked, committed, for the next pass`)) { report.recovered.push(later); return true; }
  const base = run('git', ['-C', wt, 'show', `origin/${DEFAULT_BRANCH}:scripts/desk/pre-push.sh`]);
  let checksSet = false;
  try { const v = E.configValues('pre-push-checks'); checksSet = !!v?.length && !E.isNone(v); } catch { /* unset */ }
  if (checksSet && !base.ok) return parkAgain(prePushQuestion(t.key, `scripts/desk/pre-push.sh (config §4 Pre-push checks is set, but the script is not on ${DEFAULT_BRANCH})`, committed), 'its Codex patch is committed, but the pre-push script is missing: parked, nothing pushed');
  if (!base.ok) return false;
  const script = join(state, 'codex-checks', `${t.key}.pre-push.sh`);
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, `${base.out}\n`);
  const sb = checksBox({ key: t.key, wt, state, run, paths: { DESK_HOME: E.deskHome(), DESK_CONFIG_ROOT: E.deskConfigRoot(), DESK_SKILLS_DIR: E.skillsDir() } });
  if (sb.none) return parkAgain(prePushQuestion(t.key, `scripts/desk/pre-push.sh --head (Codex has no sandbox command on ${process.platform} to run it in)`, committed), `its Codex patch is committed, but its pre-push checks have no sandbox to run in on ${process.platform}: parked, nothing pushed`);
  if (sb.fault) return parkAgain(sandboxQuestion(t.key, sb.version, sb.fault, committed), `its Codex patch is committed, but its codex cannot sandbox its pre-push checks (${sb.fault}): parked, nothing pushed`);
  // The probe's time comes off the checks', so the minute kept for the pass's end stays kept.
  // Whole milliseconds: Node refuses a fractional timeout before it starts the command.
  const checkRoom = Math.floor(Math.min(started, room()));
  if (checkRoom < 60 * 1000) { report.recovered.push(later); return true; }
  const checks = sb.box(['bash', script, '--head']);
  const pre = run(checks.bin, checks.args, { cwd: wt, timeout: checkRoom, env: sb.env, maxBuffer: 256 * 1024 * 1024 });
  if (pre.ok) return false;
  if (pre.timedOut) {
    // A run cut off for time waits for the next pass, CHECK_CUTOFFS times at most: a check that always
    // runs past its time parks rather than deferring every pass.
    const cutoffs = (Number(t.park?.codex_check_cutoffs) || 0) + 1;
    if (cutoffs >= CHECK_CUTOFFS) return parkAgain(prePushQuestion(t.key, `scripts/desk/pre-push.sh --head (cut off for time on ${cutoffs} passes, the last after ${Math.round(checkRoom / 1000)}s)`, committed), `its Codex patch is committed, but its pre-push checks ran past their time on ${cutoffs} passes: parked, nothing pushed`);
    q('set', t.key, `park.codex_check_cutoffs=${cutoffs}`);
    report.recovered.push(`${later} (cut off for time, ${cutoffs} of ${CHECK_CUTOFFS})`);
    return true;
  }
  // A run killed with no exit status (a signal, or its output past maxBuffer) failed: it parks too.
  const cmd = prePushFailure(pre.out) ?? `scripts/desk/pre-push.sh --head (${pre.code == null ? 'killed with no exit status: ' : ''}${lastOf(pre.out) ?? ''})`;
  return parkAgain(prePushQuestion(t.key, cmd, committed), `its Codex patch is committed, but the pre-push check \`${cmd}\` failed: parked naming it, nothing pushed`);
}
