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

// The record `file` in state directory `state`, or null where it is missing or not `whole`.
function readRecord(state, file, whole) {
  try {
    const r = JSON.parse(readFileSync(join(state, file), 'utf8'));
    return whole(r) ? r : null;
  } catch { return null; }
}
// Writes `fields` as this repo's record `file`, `at` when their cause was first met: the time of the record
// `read` gives where `same` says it has that cause. With no fields, removes the record.
function noteRecord(file, fields, read, same) {
  try {
    const state = E.repoStateOf(E.stateDir()), path = join(state, file);
    if (!fields) { rmSync(path, { force: true }); return; }
    const was = read(state);
    mkdirSync(state, { recursive: true });
    writeFileSync(path, `${JSON.stringify({ at: was && same(was) ? was.at : new Date().toISOString(), ...fields })}\n`);
  } catch { /* unrecorded: the call's own words still say it */ }
}

const REFUSAL = 'codex-policy-refusal.json', FALLBACK = 'codex-model-fallback.json';

// The repo's recorded refusal, read from its state directory.   -> { at, policy, why, fix, text } | null
export const readRefusal = (state) => readRecord(state, REFUSAL, (r) => r?.policy && r.why && r.text);
// The repo's recorded fallback, read from its state directory.   -> { at, subs, models } | null
export const readFallback = (state) => readRecord(state, FALLBACK, (r) => Object.keys(r?.subs ?? {}).length && Array.isArray(r.models));

// Records a review call's `refused` for its repo, or, where the policy let the call through, removes the record.
export function noteReviewCall(refused) {
  const { policy, why, fix, text } = refused ?? {};
  noteRecord(REFUSAL, refused && !refused.blocked ? { policy, why, fix, text } : null, readRefusal, (was) => was.policy === policy && was.why === why);
}
// Records the models the repo's review calls ran in place of the ones config §3b Codex review names, `subs` as
// { <configured>: <ran> }, and the `models` the login's catalog lists, or, with none, removes the record.
export function noteFallback(subs, models = []) {
  noteRecord(FALLBACK, Object.keys(subs ?? {}).length ? { subs, models } : null, readFallback, (was) => JSON.stringify(was.subs) === JSON.stringify(subs));
}
