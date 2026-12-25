// The programs desk-q's screen runs in the background, so none holds the screen: desk-env logins and
// subscription, needs-you.mjs, queue.mjs, intake.mjs admit and the Levers page's refresh, and the
// installed desk-q started again on r.
import { binDir } from './desk-env.mjs';
import {
  NEEDS_YOU_MJS,
  QUEUE_MJS,
  needsYouEnv,
  queueEnv,
} from './desk-q-model.mjs';
import { INTAKE_MJS } from './desk-q-ticket-acts.mjs';
import { spawn } from 'node:child_process';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

// `desk-env logins <args>` (or `subscription <args>`) in the background, so a check that calls each
// login's CLI, or a rule change that checks first, never holds the screen. done({ code, out, err }).
const DESK_ENV_MJS = join(dirname(fileURLToPath(import.meta.url)), 'desk-env-cli.mjs');
export const deskEnvLogins = (args, done) => deskEnvRun(['logins', ...args], done);
// What a desk-env logins run that migrated the file printed (the dated backup, each row's before and
// after, why ~/.claude moved), as lines for the message, or [] when it moved and changed nothing.
export function migrationSaid(r) {
  const out = String(r?.code === 0 ? r.out ?? '' : '').split('\n').filter((l) => l.trim());
  return out.some((l) => / -> | moved to Removed: /.test(l)) ? out.filter((l) => / -> | moved to Removed: |\(previous copy: /.test(l)) : [];
}
export const deskEnvSubscription = (args, done) => deskEnvRun(['subscription', ...args], done);
export const deskEnvRun = (args, done) => nodeRun(DESK_ENV_MJS, args, done);
// needs-you.mjs list or record in the background, so reading an item's options or recording its
// answer never holds the screen; the answer is the person's (needsYouEnv).
export const needsYouRun = (args, done) => nodeRun(NEEDS_YOU_MJS, args, done, needsYouEnv());
// queue.mjs on batch `r` in the background, in `at`, the repo's checkout (checkoutOf), so a ticket action
// never holds the screen.
export const queueRunBg = (r, args, at, done) => nodeRun(QUEUE_MJS, args, done, queueEnv(r, at), at.cwd);
// intake.mjs admit in the background in `at` (its checkout and admitEnv's environment), each line it
// prints passed to onLine as it comes.
export const admitRun = (args, at, onLine, done) => nodeRun(INTAKE_MJS, args, done, at.env, at.cwd, onLine);
function nodeRun(script, args, done, env = process.env, cwd = undefined, onLine = null) {
  const p = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env, cwd });
  let out = '', err = '', part = '';
  if (onLine) p.stdout.on('data', (d) => { const ls = (part + d).split('\n'); part = ls.pop(); for (const l of ls) if (l.trim()) onLine(l); });
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { err += d; });
  p.on('error', (e) => done({ code: 1, out, err: e.message }));
  p.on('close', (code) => { if (onLine && part.trim()) onLine(part); done({ code, out, err }); });
}
// The Levers page's refresh (levers-refresh.mjs) in the background, so the screen keeps drawing while it
// builds. done() once it has ended, whatever it did: the page and build.json say.
export const rebuildLevers = (done) => refreshRun('levers-refresh.mjs', done);
// The unblock map's (unblock-refresh.mjs), the same way: its pages and pages.json say.
export const rebuildMap = (done) => refreshRun('unblock-refresh.mjs', done);
function refreshRun(script, done) {
  let ended = false;
  const end = () => { if (!ended) { ended = true; done(); } };
  const p = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), script)], { stdio: 'ignore' });
  p.on('error', end);
  p.on('close', end);
}

// R, or an idle moment, on an old desk-q: the installed one started in this terminal with this one's
// arguments (`args`) and the screen's place, view, selection and filters (`state`, which takeResume
// reads), this one ending with its code once it ends, under the node flags this one was started with (bin/desk-q).
// One that cannot be started, or crashes within START_MS (its check passed, but its screen did not open:
// a queue it cannot read), is not where this one ends: this release's own desk-q opens again on `state`,
// with `failed` { on: release `on`, why: its error } on its status line, and the idle restart not trying `on` again.
const RESUME_VAR = 'DESK_Q_RESUME';
const OWN_DESK_Q = join(dirname(fileURLToPath(import.meta.url)), 'desk-q.mjs');
export const START_MS = 60_000;
// A desk-q's exit that is not a crash: q (0), Ctrl-C (130, the person's interrupt), and SIGHUP or SIGTERM,
// which it ends on with 129 or 143.
const NOT_A_CRASH = new Set([0, 129, 130, 143]);
export function restartInstalled(args, state = null, on = null, { installed = join(binDir(), 'desk-q.mjs'), own = OWN_DESK_Q, exit = process.exit, clock = Date.now } = {}) {
  const start = (script, s) => {
    const env = s ? { ...process.env, [RESUME_VAR]: JSON.stringify(s) } : process.env;
    return spawn(process.execPath, [...process.execArgv, script, ...args], { stdio: ['inherit', 'inherit', 'pipe'], env });
  };
  // The new desk-q's errors still reach the terminal; the last few KB are kept for the reason.
  const at = clock();
  let err = '', reopened = false;
  const reopen = (why) => {
    if (reopened) return;
    reopened = true;
    const p = start(own, { ...(state ?? {}), failed: { on, why } });
    p.stderr.pipe(process.stderr);
    p.on('error', (e) => { console.error(`desk-q could not start again: ${why}; nor on the release it started on: ${e.message}`); exit(1); });
    p.on('close', (code) => exit(code ?? 1));
  };
  const p = start(installed, state);
  p.stderr.on('data', (d) => { process.stderr.write(d); err = (err + d).slice(-4096); });
  p.on('error', (e) => reopen(e.message));
  // On 'close', not 'exit': 'exit' can come before the last of its stderr is read, and so before the reason.
  p.on('close', (code, signal) => {
    if (reopened) return;
    if (signal || NOT_A_CRASH.has(code) || clock() - at >= START_MS) return exit(code ?? 1);
    reopen(errorLine(err) ?? `it exited with code ${code}`);
  });
}
// Node's own report of an uncaught error in a process's stderr: its `Error: …` line, not the stack under
// it or the version after, else its last line; null with none.
function errorLine(err) {
  const lines = err.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => /^[A-Z]\w*(Error|Exception)\b/.test(l)) ?? lines.filter((l) => !/^at |^Node\.js v/.test(l)).at(-1) ?? null;
}
// The state a restart handed over, taken out of the environment so nothing this desk-q starts inherits it; null with none.
export function takeResume(env = process.env) {
  const s = env[RESUME_VAR];
  delete env[RESUME_VAR];
  try { const v = s ? JSON.parse(s) : null; return v && typeof v === 'object' ? v : null; } catch { return null; }
}
// Whether the installed desk-q starts, before this one leaves the screen for it: its --help run in the
// background, which loads every module and reads no queue. done({ ok, why }), `why` its last error line.
const CHECK_TIMEOUT_MS = 30_000;
export function checkInstalled(done) {
  const p = spawn(process.execPath, [...process.execArgv, join(binDir(), 'desk-q.mjs'), '--help'], { stdio: ['ignore', 'ignore', 'pipe'], timeout: CHECK_TIMEOUT_MS });
  let err = '', ended = false;
  const end = (r) => { if (!ended) { ended = true; done(r); } };
  p.stderr.on('data', (d) => { err += d; });
  p.on('error', (e) => end({ ok: false, why: e.message }));
  p.on('close', (code, signal) => {
    if (code === 0) return end({ ok: true, why: null });
    end({ ok: false, why: signal ? `it did not start within ${CHECK_TIMEOUT_MS / 1000}s` : errorLine(err) ?? `it exited with code ${code}` });
  });
}
