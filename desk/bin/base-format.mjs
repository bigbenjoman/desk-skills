// A batch base red only on checks a format or codegen run fixes (config §4 "Checks a format or codegen
// run fixes") is fixed by the pass: §4 Format or §4 Codegen is run in the base's own worktree, what it
// changes is committed, and the commit is pushed as a fast-forward, never forced. The settle verb that
// decides it is pass/settle.mjs baseFormat; this module maps the red checks and makes the run.
//
// The commands are the base's own merged scripts, which no reviewer read as one change, so they run with
// no key in their environment (keylessEnv, and with-lock.sh under DESK_NO_KEYS) and no git hook runs for
// the commit or the push: what the base's code can do is change its own files, nothing more.
//
// What it did is kept in <state>/base-format.json, one entry per red head: { [ranId]: { at, sha, outcome,
// commit?, why? } }, so each red head is run at most once and a head still red after it goes on as before.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { secretEnvNames } from './env-secrets.mjs';

const FILE = 'base-format.json';
export const RUN_TIMEOUT_MS = 10 * 60 * 1000;
const GIT_TIMEOUT_MS = 120_000;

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
const quote = (out) => String(out ?? '').split('\n').map((l) => l.trim()).filter(Boolean).slice(-10).join('\n').slice(-800);
// git with no hook, whatever the worktree's config says, in `env`.
const hookless = (path, env) => (args, timeout = GIT_TIMEOUT_MS) => {
  const r = spawnSync('git', ['-C', path, '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', env, timeout, stdio: ['ignore', 'pipe', 'pipe'] });
  // A success is read from stdout alone (an empty one is a clean status, and a warning on stderr is not
  // a change); only a failure is given words for an empty output.
  if (r.status === 0) return { ok: true, out: String(r.stdout ?? '').trim() };
  return { ok: false, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() || r.error?.message || `git exited ${r.status}` };
};
// git refusing a push that is not a fast-forward, rather than a hook or a ruleset (`[remote rejected]`).
const nonFastForward = (out) => /non-fast-forward|fetch first|\[rejected\]/i.test(out) && !/\[remote rejected\]/i.test(out);

// Runs `items` ([{ fix, dir, cmd }]) in base worktree `path`, at origin's `base` where it is still `sha`
// (the red head), commits what they changed and pushes it to `base` without force. `run(item, env)` runs
// one command (baseline.mjs runItem in the pass) -> { code, out, stopped }. `env` is the pass's own
// environment, which the commands get keyless; the push alone uses it whole.
//   -> { outcome: 'pushed', commit } | { outcome: 'unchanged' } | { outcome: 'moved', why }
//    | { outcome: 'failed', why } | { outcome: 'rejected', why } | { outcome: 'error', why }
// Every outcome but `pushed` leaves the worktree back at origin's base, as it was found.
export function runBaseFormat({ path, base, sha, items, run, env = process.env, checks = [] }) {
  const keyless = keylessEnv(env);
  const git = hookless(path, keyless);
  const gitPush = hookless(path, env);
  const fetched = git(['fetch', '-q', 'origin', `refs/heads/${base}:refs/remotes/origin/${base}`]);
  if (!fetched.ok) return { outcome: 'error', why: `could not fetch ${base} from origin: ${firstLine(fetched.out)}` };
  const dirty = git(['status', '--porcelain']);
  if (!dirty.ok || dirty.out) return { outcome: 'error', why: `the base worktree ${path} has uncommitted changes, so nothing ran there` };
  const tip = git(['rev-parse', `origin/${base}`]).out;
  if (tip !== sha) return { outcome: 'moved', why: `origin's ${base} moved from the red head ${String(sha).slice(0, 12)} to ${tip.slice(0, 12)}` };
  const ahead = git(['rev-list', '--count', `origin/${base}..HEAD`]);
  if (ahead.out !== '0') return { outcome: 'error', why: `the base worktree ${path} holds ${ahead.out} commit(s) origin's ${base} does not, so nothing ran there` };
  const at = git(['merge', '-q', '--ff-only', `origin/${base}`]);
  if (!at.ok) return { outcome: 'error', why: `could not fast-forward ${path} to origin/${base}: ${firstLine(at.out)}` };
  const back = () => { git(['reset', '-q', '--hard', `origin/${base}`]); git(['clean', '-fdq']); };
  for (const it of items) {
    const r = run(it, keyless);
    if (r.code !== 0 || r.stopped) {
      back();
      const what = it.dir === '.' ? it.cmd : `${it.dir}: ${it.cmd}`;
      return { outcome: 'failed', why: `§4 ${it.fix === 'format' ? 'Format' : 'Codegen'} \`${what}\` ${r.stopped ? `did not finish in ${RUN_TIMEOUT_MS / 1000}s` : `exited ${r.code}`}${quote(r.out) ? `: ${quote(r.out)}` : ''}` };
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
  const pushed = gitPush(['push', '--no-verify', 'origin', `HEAD:refs/heads/${base}`]);
  if (!pushed.ok) {
    back();
    const why = pushed.out.split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join(' ');
    return { outcome: 'rejected', why: nonFastForward(pushed.out) ? `origin's ${base} moved before the push, so it was not a fast-forward and desk did not force it (${why})` : `the push was refused (${why})` };
  }
  return { outcome: 'pushed', commit };
}
