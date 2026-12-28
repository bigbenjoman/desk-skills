// A worker's runs that gave up waiting for their lock, and its suite runs that ran, kept for the phase
// gates (phase2-metrics.mjs), which look back further than the lease log or the run records are kept.
//
//   <lease dir>/test-skips/<YYYY-MM>.jsonl     one line a run, by the UTC month it was logged in
//
// test-runs.mjs logs each as it closes the run's record, for a run a worker's DESK_EXIT_KEY names:
//   gave-up  a run of any recorded class that waited and never started: at --timeout, stopped in the
//            queue (desk-wait.mjs), or its process gone while it waited. Not one that keeps its place for
//            the ticket's resume (with-lock.sh exit 76), nor one whose job token the broker failed to
//            give, which goes on to the light slot (job-token.mjs).
//   ran      a test or light run whose command finished, exit 0 or 1 (a killed run finished nothing).
// A line: { at, kind, cls, repo (its slug), ticket, worktree, dir (the command's, from the worktree's
// root), commit (HEAD as it started to wait, or for a run that ran as it started), clean (on a run that
// ran: no tracked file was changed as it started), suites (the test files the command names, else the command itself), cmd (the
// command without them or its worker caps), items (how many §4 Unit tests items its directory has, where
// it is one of them: a run of each is every suite; else 0) }.
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import * as E from './desk-env.mjs';
import { jsonlRows } from './jsonl-rows.mjs';

// The classes that run test suites: a typecheck or a lint that gave up is logged, and counts for nothing.
export const SUITE_CLASSES = Object.freeze(['test', 'light']);
// A month's file is dropped once this many later months have begun: past any gate's window, extended.
const KEEP_MONTHS = 4;

const skipsDir = (dir) => join(dir, 'test-skips');
const MONTH = /^(\d{4})-(\d{2})\.jsonl$/;
const monthNo = (y, m) => Number(y) * 12 + Number(m);

// ---- what a run runs ---------------------------------------------------------------------------------
const TEST_FILE = /^(?:\S*\/)?(?:test_[^/\s]+|[^/\s]+(?:_test|[._-](?:test|spec)))\.[A-Za-z0-9]+$/;
// The caps a worker or with-lock.sh (run-bounds.mjs bound) adds: Jest's, turbo's and tests/run.sh's.
const CAPS = /(^| )(?:--(?:maxWorkers|concurrency)(?:=| )\S+|-j ?\d+)(?= |$)/g;
// A command line as { cmd, suites } (the header). with-lock.sh's own wrapper (local-gate.mjs), a shell given
// the command as a string (`bash -c`, the pre-push hook's form), an `env` with its settings, §4 Command prefix,
// the shell's own path and the path `at` of the directory it runs in (tests/related.sh names the last two and
// the `env`) are taken off, so one command reads alike however it is run.
export function suitesOf(line, prefix = '', at = '') {
  let s = String(line).replace(/^\S*node \S*local-gate\.mjs run --key .*? -- /s, '').trim().replace(/\s+/g, ' ');
  for (let was = null; was !== s;) {
    was = s;
    s = s.replace(/^env (?:[A-Za-z_]\w*=\S* )+/, '').replace(/^(?:\/\S*\/)?(?:ba|z|da)?sh -c /, '');
    if (prefix && s.startsWith(`${prefix} `)) s = s.slice(prefix.length + 1);
  }
  s = s.replace(/^\/\S*\/((?:ba|z)?sh) /, '$1 ');
  if (at) s = s.split(' ').map((w) => (w.startsWith(`${at}/`) ? w.slice(at.length + 1) : w)).join(' ');
  const words = s.replace(CAPS, '').trim().split(' ');
  const files = words.filter((w) => TEST_FILE.test(w)).map((w) => w.replace(/^\.\//, ''));
  const cmd = words.filter((w) => !TEST_FILE.test(w)).join(' ').replace(/(?: --)+$/, '');
  return { cmd, suites: files.length ? files : [cmd] };
}
// Whether a run ({ cmd, suites }) names no suite, so it runs all its command does.
const whole = (r) => r.suites[0] === r.cmd;

const HEAD_ARGS = ['rev-parse', '--show-toplevel', '--show-prefix', 'HEAD'];
// It runs beside the command, so it takes no index lock the command's own git may want.
const STATUS_ARGS = ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'];
const GIT_MS = 10_000;
const gitLater = async (...args) => (await promisify(execFile)('git', args, { encoding: 'utf8', timeout: GIT_MS })).stdout;
// The run of `line` from what HEAD_ARGS printed for its directory.
function described(line, head, more = {}) {
  const [worktree, prefix, commit] = head.split('\n');
  const dir = prefix.replace(/\/$/, '') || '.';
  let pre = '', items = [];
  try {
    pre = E.commandPrefix();
    items = [].concat(E.configValues('test-cmd') ?? []).filter((v) => !E.isNone(v)).map((v) => E.parseCommandItem(v));
  } catch { /* no config here: no run is known to be every suite */ }
  const what = suitesOf(line, pre, dir === '.' ? worktree : join(worktree, dir));
  const here = new Set(items.filter((i) => (i.dir || '.') === dir).map((i) => suitesOf(i.cmd, pre).cmd));
  return { repo: E.repoSlug(), worktree, dir, commit, ...more, ...what, items: whole(what) && here.has(what.cmd) ? here.size : 0 };
}
// What the run of `line` in this directory tests, as a run record keeps it while it waits: the header's
// fields but at, kind, cls, ticket and clean. Null outside a git worktree, or in one with no commit.
export function runOf(line) {
  try { return described(line, execFileSync('git', HEAD_ARGS, { encoding: 'utf8', timeout: GIT_MS, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return null; }
}
// The same for a run whose command starts now, with `clean`: a promise, never rejected, so the command
// does not start late for it.
export async function startedRunOf(line) {
  try {
    const [head, changed] = await Promise.all([gitLater(...HEAD_ARGS), gitLater(...STATUS_ARGS)]);
    return described(line, head, { clean: changed === '' });
  } catch { return null; }
}

// ---- the log -----------------------------------------------------------------------------------------
// Logs the closed run record `rec` (test-runs.mjs) under lease directory `dir`, where it is one the
// header names. Never throws: the log is a measurement.
export function logClosed(rec, { now = Date.now(), dir }) {
  try {
    if (!rec.ticket || !rec.run) return;
    const waited = rec.started_at == null && !rec.keeps_place && !rec.goes_on && ['gave-up', 'orphaned'].includes(rec.outcome);
    const ran = rec.outcome === 'exited' && [0, 1].includes(rec.code) && SUITE_CLASSES.includes(rec.cls);
    if (!waited && !ran) return;
    const at = new Date(now).toISOString();
    const file = join(skipsDir(dir), `${at.slice(0, 7)}.jsonl`); // cut-ok: a date's month
    if (!existsSync(file)) { mkdirSync(dirname(file), { recursive: true }); prune(now, dir); }
    appendFileSync(file, `${JSON.stringify({ at, kind: ran ? 'ran' : 'gave-up', cls: rec.cls, ticket: rec.ticket, ...rec.run })}\n`);
  } catch { /* not logged */ }
}
const months = (dir) => { try { return readdirSync(skipsDir(dir)).filter((n) => MONTH.test(n)).sort(); } catch { return []; } };
function prune(now, dir) {
  const d = new Date(now), current = monthNo(d.getUTCFullYear(), d.getUTCMonth() + 1);
  for (const n of months(dir)) {
    const [, y, m] = MONTH.exec(n);
    if (current - monthNo(y, m) > KEEP_MONTHS) try { unlinkSync(join(skipsDir(dir), n)); } catch { /* gone meanwhile */ }
  }
}
// Every line kept under lease directory `dir`, oldest month first.
export const readSkips = (dir) => months(dir).flatMap((n) => jsonlRows(join(skipsDir(dir), n)));

// ---- which give-ups were made good ---------------------------------------------------------------------
const sameFile = (a, b) => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
// Whether the runs `ran` ran every suite the give-up `g` did not: by name, or in a run of the same
// command naming none, or in a run of each §4 Unit tests item, in the same directory.
export function madeGood(g, ran) {
  const here = ran.filter((r) => r.dir === g.dir);
  if (here.some((r) => whole(r) && r.cmd === g.cmd)) return true;
  const each = here.filter((r) => r.items);
  if (each.some((r) => new Set(each.map((x) => x.cmd)).size >= r.items)) return true;
  return !whole(g) && g.suites.every((s) => here.some((r) => !whole(r) && r.suites.some((x) => sameFile(x, s))));
}
