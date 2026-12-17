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
const LEVERS_REFRESH_MJS = join(dirname(fileURLToPath(import.meta.url)), 'levers-refresh.mjs');
export function rebuildLevers(done) {
  let ended = false;
  const end = () => { if (!ended) { ended = true; done(); } };
  const p = spawn(process.execPath, [LEVERS_REFRESH_MJS], { stdio: 'ignore' });
  p.on('error', end);
  p.on('close', end);
}

// r on an old desk-q: the installed one started in this terminal with this one's arguments (`args`),
// this one ending with its code once it ends, under the node flags this one was started with (bin/desk-q).
export function restartInstalled(args) {
  const p = spawn(process.execPath, [...process.execArgv, join(binDir(), 'desk-q.mjs'), ...args], { stdio: 'inherit' });
  p.on('error', (e) => { console.error(`desk-q could not start again: ${e.message}`); process.exit(1); });
  p.on('exit', (code) => process.exit(code ?? 1));
}
