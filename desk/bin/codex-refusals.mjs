// A review's Codex call that one of desk's own policy files refused before codex started, in the words the
// review posts (its results file's `codex.fault`) and needs-you lists. The repo's last one is kept in its
// state directory until a review's call there passes the policy. Beside it, the models its reviews run in
// place of ones the login does not serve, until a call needs none.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clipText } from './cut-text.mjs';
import * as E from './desk-env.mjs';

// The flags whose value is a path on this computer, which no PR text may carry.
const PATHS = ['--cd', '--output-last-message'];

// The call's arguments as asked for, less its prompt and paths.
function shownArgs(args) {
  if (!Array.isArray(args)) return 'none';
  const at = args.indexOf('--');
  const own = args.filter((_, i) => i < (at < 0 ? 1 : at));
  return own.map((a, i) => (PATHS.includes(own[i - 1]) ? '…' : a)).join(' ');
}
const line = (s, n) => clipText(s.replace(/\s+/g, ' ').trim(), n);

// What stopped a call: `policy` the file that refused it, `why`, and `fix` the person's step where the
// cause is a setting of theirs. `blocked` marks a login's own block, which needs-you lists as the login's.
//   -> { policy, why, fix, blocked, text }, `text` within the 400 characters verdict.mjs takes as a fault,
//      with room for `config fault: ` before it and the role desk-codex names after it
export const refusal = ({ policy, why, fix = null, blocked = false }, args) => ({ policy, why, fix, blocked,
  text: `${policy} refused the Codex call: ${line(why, 150)}; arguments: ${line(shownArgs(args), 150)}` });

const refusalPath = (state) => join(state, 'codex-policy-refusal.json');

// Records a review call's `refused` for its repo, `at` when this cause was first met, or, where the policy
// let the call through, removes the record.
export function noteReviewCall(refused) {
  try {
    const state = E.repoStateOf(E.stateDir());
    if (!refused || refused.blocked) { rmSync(refusalPath(state), { force: true }); return; }
    const was = readRefusal(state);
    const same = was?.policy === refused.policy && was.why === refused.why;
    mkdirSync(state, { recursive: true });
    writeFileSync(refusalPath(state), `${JSON.stringify({ at: same ? was.at : new Date().toISOString(), policy: refused.policy, why: refused.why, fix: refused.fix, text: refused.text })}\n`);
  } catch { /* unrecorded: the review's own text still says it */ }
}

const fallbackPath = (state) => join(state, 'codex-model-fallback.json');

// Records the models the repo's review calls ran in place of the ones config §3b Codex review names, `subs` as
// { <configured>: <ran> }, and the `models` the login's catalog lists, `at` when that began; with none, removes
// the record.
export function noteFallback(subs, models = []) {
  try {
    const state = E.repoStateOf(E.stateDir());
    if (!Object.keys(subs ?? {}).length) { rmSync(fallbackPath(state), { force: true }); return; }
    const was = readFallback(state);
    const same = JSON.stringify(was?.subs) === JSON.stringify(subs);
    mkdirSync(state, { recursive: true });
    writeFileSync(fallbackPath(state), `${JSON.stringify({ at: same ? was.at : new Date().toISOString(), subs, models })}\n`);
  } catch { /* unrecorded: the call's own stderr still says it */ }
}

// The repo's recorded fallback, read from its state directory.   -> { at, subs, models } | null
export function readFallback(state) {
  try {
    const r = JSON.parse(readFileSync(fallbackPath(state), 'utf8'));
    return Object.keys(r?.subs ?? {}).length && Array.isArray(r.models) ? r : null;
  } catch { return null; }
}

// The repo's recorded refusal, read from its state directory.   -> { at, policy, why, fix, text } | null
export function readRefusal(state) {
  try {
    const r = JSON.parse(readFileSync(refusalPath(state), 'utf8'));
    return r?.policy && r.why && r.text ? r : null;
  } catch { return null; }
}
