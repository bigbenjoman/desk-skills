// A batch base red only on checks a format or codegen run fixes (config §4 "Checks a format or codegen
// run fixes") is fixed by the pass: §4 Format or §4 Codegen is run in the base's own worktree, what it
// changes is committed, and the commit is pushed as a fast-forward, never forced. The settle verb that
// decides it is pass/settle.mjs baseFormat; this module maps the red checks and makes the run.
//
// The commands are the base's own merged scripts, which no reviewer read as one change, so they run with
// no key in their environment (keylessEnv, and with-lock.sh under DESK_NO_KEYS), and no git hook runs for
// the commit or the push. Every git call after them runs keyless too, but the push, which needs the
// pass's credentials: it is refused where the commands changed any git config the push would read. Files
// under HOME are not walled off (until a filesystem sandbox, as with-lock.sh's worker runs), so a command
// can still read them.
//
// What it did is kept in <state>/base-format.json, one entry per red spell: { [ranId]: { at, sha, redHead,
// outcome, commit?, why? } }, so each spell is run at most once and a base still red after it goes on as before.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { secretEnvNames } from './env-secrets.mjs';
import { catchUp, checkQuote, git as baseGit, nonFastForward } from './base-sync.mjs';

const FILE = 'base-format.json';
export const RUN_TIMEOUT_MS = 10 * 60 * 1000;

// The fixes red base record `checks` ([{ name, jobs? }], base-red.mjs) needs, given §4 "Checks a format
// or codegen run fixes" (`map`, parseFixChecks' checks): a check is fixed by its own name's fix, else,
// for a summary check, by its failed jobs' where every one of them is named. -> { fixes: [kind], unmapped: [name] }
export function fixesFor(checks, map) {
  const of = new Map((map ?? []).map((c) => [c.name, c.fix]));
  const fixes = new Set();
  const unmapped = [];
  for (const c of checks ?? []) {
    if (of.has(c.name)) { fixes.add(of.get(c.name)); continue; }
    const jobs = c.jobs ?? [];
    if (jobs.length && jobs.every((j) => of.has(j))) { for (const j of jobs) fixes.add(of.get(j)); continue; }
    unmapped.push(c.name);
  }
  return { fixes: [...fixes].sort(), unmapped };
}

// `env` with every variable that holds a key left out (env-secrets.mjs, the list worker test runs clear),
// and DESK_NO_KEYS set so with-lock.sh clears them again for anything it starts.
function keylessEnv(env = process.env) {
  const drop = new Set(secretEnvNames(env));
  return { ...Object.fromEntries(Object.entries(env).filter(([k]) => !drop.has(k))), DESK_NO_KEYS: '1' };
}

export function readRuns(state) {
  try { return JSON.parse(readFileSync(join(state, FILE), 'utf8')) ?? {}; } catch { return {}; }
}
export function writeRun(state, id, rec) {
  const runs = readRuns(state);
  // Only the newest few red heads are kept: an older one's head is never red again.
  const kept = Object.entries({ ...runs, [id]: rec }).sort(([, a], [, b]) => String(a.at).localeCompare(String(b.at))).slice(-50);
  mkdirSync(state, { recursive: true });
  const f = join(state, FILE);
  writeFileSync(`${f}.tmp`, `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`);
  renameSync(`${f}.tmp`, f);
}

const firstLine = (s) => String(s ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';

// Runs `items` ([{ fix, dir, cmd }]) in base worktree `path`, at origin's `base` where it is still `sha`
// (the tip the red was read at), commits what they changed and pushes it to `base` without force.
// `run(item, env)` runs one command (baseline.mjs runItem in the pass) -> { code, out, stopped }. `env`
// is the pass's own environment: the fetch before the commands and the push after them use it whole,
// and the commands and every git call after them get it keyless.
//   -> { outcome: 'pushed', commit } | { outcome: 'unchanged' } | { outcome: 'moved', why }
//    | { outcome: 'failed', why } | { outcome: 'rejected', why } | { outcome: 'error', why }
// Every outcome but `pushed` leaves the worktree back at origin's base, as it was found.
export function runBaseFormat({ path, base, sha, items, run, env = process.env, checks = [] }) {
  const keyless = keylessEnv(env);
  const git = (args) => baseGit(path, args, { hookless: true, env: keyless });
  const before = { hookless: true, env };
  const caught = catchUp(path, base, null, before);
  if (caught) return { outcome: 'error', why: `${caught}, so nothing ran there` };
  const tip = baseGit(path, ['rev-parse', `origin/${base}`], before).out;
  if (tip !== sha) return { outcome: 'moved', why: `origin's ${base} moved from the red head ${String(sha).slice(0, 12)} to ${String(tip).slice(0, 12)}` };
  // The git config the push reads, as it was before the commands ran (read, never run: --list starts nothing).
  const config = () => baseGit(path, ['config', '--list', '--show-origin'], before);
  const config0 = config();
  if (!config0.ok) return { outcome: 'error', why: `could not read the git config of ${path}: ${firstLine(config0.out)}` };
  const back = () => { git(['reset', '-q', '--hard', `origin/${base}`]); git(['clean', '-fdq']); };
  for (const it of items) {
    const r = run(it, keyless);
    if (r.code !== 0 || r.stopped) {
      back();
      const what = it.dir === '.' ? it.cmd : `${it.dir}: ${it.cmd}`;
      const out = checkQuote(r.out);
      return { outcome: 'failed', why: `§4 ${it.fix === 'format' ? 'Format' : 'Codegen'} \`${what}\` ${r.stopped ? `did not finish in ${RUN_TIMEOUT_MS / 1000}s` : `exited ${r.code}`}${out ? `: ${out}` : ''}` };
    }
  }
  const changed = git(['status', '--porcelain']);
  if (!changed.ok) { back(); return { outcome: 'error', why: `could not read what the run changed: ${firstLine(changed.out)}` }; }
  if (!changed.out) return { outcome: 'unchanged' };
  const kinds = [...new Set(items.map((i) => i.fix))].join(' and ');
  const message = `chore: ${kinds} ${base}, red on ${checks.map((c) => `"${c}"`).join(', ') || 'its checks'}\n\nRun by the desk pass on ${String(sha).slice(0, 12)} (§3b "Settle: format and codegen on a red base").`;
  const added = git(['add', '-A']);
  const made = added.ok ? git(['commit', '-q', '--no-verify', '-m', message]) : added;
  if (!made.ok) { back(); return { outcome: 'error', why: `could not commit what the run changed: ${firstLine(made.out)}` }; }
  const commit = git(['rev-parse', 'HEAD']).out;
  // A command that rewrote the git config (a credential helper, an ssh command, a url rewrite) would have the
  // push, which runs with the pass's credentials, run what it wrote: such a push is not made.
  const config1 = config();
  if (!config1.ok || config1.out !== config0.out) { back(); return { outcome: 'error', why: `the git config ${path} reads changed while ${kinds} ran, so desk did not push` }; }
  const pushed = baseGit(path, ['push', '--no-verify', 'origin', `HEAD:refs/heads/${base}`], before);
  if (!pushed.ok) {
    back();
    const why = pushed.out.split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join(' ');
    return { outcome: 'rejected', why: nonFastForward(pushed.out) ? `origin's ${base} moved before the push, so it was not a fast-forward and desk did not force it (${why})` : `the push was refused (${why})` };
  }
  return { outcome: 'pushed', commit };
}
