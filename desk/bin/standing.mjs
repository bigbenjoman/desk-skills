#!/usr/bin/env node
// Standing answers: config §3 `standing-<class>`, one row per routine action class desk takes.
//   yes  desk takes it, and lists it under "Taken for you" in the check-in digest (<state>/taken.jsonl)
//   tap  desk raises one item with one action when it is due; the approval covers only what it showed
//   ask  each one is the person's
//   no   desk never takes it
// Unset, a class reads the §3 rows it read before (CLASSES' legacy), so the rows change nothing a
// config already grants until they are set. A production class has no such row: unset it is `ask`,
// and config refuses `yes` (config-schema.mjs REFUSED_VALUES), which reads as `no` here.
//
// The merge class's tap is the batch's approval, `approved.merge` on its queue:
//   { batch, target, heads: { <pr>: <head sha> }, at, by: 'tap' }
// written by `queue.mjs approve-batch` from the PRs the item showed (`merge_tap` on the queue, which the
// merge driver fills with each green PR it may not merge yet). A PR merges under it only at that head
// and into that target; `approved.merge=true`, from before the heads were kept, approves no head.
//
//   standing.mjs answer <class>                      <answer>\t<row|legacy|default>\t<why>
//   standing.mjs perm <class>                        yes, ask or no, as the class's older reader takes it
//   standing.mjs taken <class> "<what>" [--ticket <KEY>] [--pr <n>]
//       logs it under Taken for you where the class's row is yes; nothing otherwise. Always exit 0
//   standing.mjs covers <pr> <head sha> <target>     exit 0 where the batch's tap approved this PR at
//                                                    this head into this target, else 1 saying why
// Exit 2 on usage.
import { appendFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLASSES = Object.freeze({
  merge: { row: 'standing-merge', legacy: ['autopilot-merge', 'pr-merge-green'] },
  undraft: { row: 'standing-undraft', legacy: ['pr-ready'] },
  // batch-base-push unset is `ask` (desk-env basePushGrant).
  'base-push': { row: 'standing-base-push', legacy: ['batch-base-push'], unsetIs: 'ask' },
  'ci-rerun': { row: 'standing-ci-rerun', legacy: ['ci-rerun'] },
  upload: { row: 'standing-upload', legacy: ['pr-images'] },
  'prod-deploy': { row: 'standing-prod-deploy', prod: true },
  'prod-migration': { row: 'standing-prod-migration', prod: true },
});
export const PROD_CLASSES = Object.freeze(Object.keys(CLASSES).filter((c) => CLASSES[c].prod));
// The rows of the production classes, whose `yes` config refuses (config-schema.mjs), and why.
export const PROD_ROWS = Object.freeze(PROD_CLASSES.map((c) => CLASSES[c].row));
export const PROD_REFUSED_WHY = 'a production action always waits for a person';
const ANSWERS = ['yes', 'tap', 'ask', 'no'];

const classOf = (cls) => {
  const c = CLASSES[cls];
  if (!c) throw new Error(`standing: unknown class "${cls ?? ''}": want one of ${Object.keys(CLASSES).join(', ')}`);
  return c;
};

// A class's answer. `orUnset(id)` reads a §3 row as permissionOrUnset does (null unset, else its word);
// `refused(id)` whether the row holds a word config refuses. -> { answer, by, why }, by `row` (its
// standing row is set), `legacy` (the rows it read before) or `default`.
export function answerOf(cls, { orUnset, refused = () => false }) {
  const c = classOf(cls);
  const v = orUnset(c.row);
  if (v != null) {
    if (refused(c.row)) return { answer: 'no', by: 'row', why: `config §3 ${c.row} is "${v}", which config refuses: ${PROD_REFUSED_WHY}` };
    const answer = ANSWERS.includes(v) ? v : 'no';
    return { answer, by: 'row', why: `config §3 ${c.row} is "${v}"` };
  }
  if (c.prod) return { answer: 'ask', by: 'default', why: `config §3 ${c.row} is unset, which is ask` };
  // `why` names the rows that decide it, as the older readers did: every row at yes, else the rows at
  // neither yes nor ask, else the rows at ask.
  const rows = c.legacy.map((id) => ({ id, v: orUnset(id) ?? c.unsetIs ?? 'no' }));
  const said = (list) => `config §3 ${list.map((r) => `${r.id} is "${r.v}"`).join(' and ')}`;
  const off = rows.filter((r) => r.v !== 'yes' && r.v !== 'ask');
  if (rows.every((r) => r.v === 'yes')) return { answer: 'yes', by: 'legacy', why: said(rows) };
  if (off.length) return { answer: 'no', by: 'legacy', why: said(off) };
  return { answer: 'ask', by: 'legacy', why: said(rows.filter((r) => r.v === 'ask')) };
}

// The class's answer as its older reader takes a §3 value: tap is ask, which each of those readers
// turns into the class's one item (the merge driver's tap, the pass's base-push item).
export const permOf = (a) => (a.answer === 'tap' ? 'ask' : a.answer);

// ---- Taken for you ---------------------------------------------------------------------------------
const TAKEN_FILE = 'taken.jsonl';
// Appends one line to <state>/taken.jsonl, only where `a` is the class's row at yes: an action taken
// under the older rows is not one the person set a standing answer for.
export function logTaken(state, cls, a, { what, ticket = null, pr = null, at = new Date().toISOString() }) {
  if (!(a.by === 'row' && a.answer === 'yes')) return false;
  mkdirSync(state, { recursive: true });
  appendFileSync(join(state, TAKEN_FILE), `${JSON.stringify({ at, class: cls, what, ...(ticket ? { ticket } : {}), ...(pr != null ? { pr: Number(pr) } : {}) })}\n`);
  return true;
}
// Every line of <state>/taken.jsonl, oldest first; a line that does not parse is skipped.
export function readTaken(state) {
  let text = '';
  try { text = readFileSync(join(state, TAKEN_FILE), 'utf8'); } catch { return []; }
  return text.split('\n').filter(Boolean).flatMap((l) => { try { const o = JSON.parse(l); return o && o.class && o.at ? [o] : []; } catch { return []; } });
}

// ---- the merge class's pinned approval -------------------------------------------------------------
// A full 40-hex head equal to another, in any case (promotion-owner.mjs's approval compares heads so too).
export const sameSha = (a, b) => typeof a === 'string' && typeof b === 'string' && /^[0-9a-f]{40}$/i.test(a) && a.toLowerCase() === String(b).toLowerCase();
// Whether queue `q`'s tap approved PR `pr` at head `sha` into `target`. -> { ok, why }.
export function approvalCovers(q, pr, sha, target) {
  const a = q?.approved?.merge;
  if (a === true) return { ok: false, why: 'merging was approved for this batch before approvals kept the heads shown, so it approves no head' };
  if (!a || typeof a !== 'object') return { ok: false, why: 'no PR of this batch is approved to merge yet' };
  if (a.batch != null && q.batch != null && a.batch !== q.batch) return { ok: false, why: `the approval on the queue is batch ${a.batch}'s, not ${q.batch}'s` };
  if (a.target !== target) return { ok: false, why: `the approval is for merges into ${a.target ?? 'no branch'}, not ${target}` };
  const was = a.heads?.[String(pr)];
  if (was == null) return { ok: false, why: `#${pr} was not among the PRs approved` };
  if (!sameSha(was, sha)) return { ok: false, why: `#${pr}'s head moved from ${String(was).slice(0, 9)}, the head approved, to ${String(sha).slice(0, 9)}` }; // cut-ok: a sha
  return { ok: true, why: `approved at ${String(sha).slice(0, 9)} into ${target}` };
}
// The PRs `merge_tap` holds that the approval does not cover, as the item shows them: [{ pr, sha }].
export function tapWaiting(q) {
  const t = q?.merge_tap;
  if (!t?.target || !t.heads) return [];
  return Object.entries(t.heads).filter(([, sha]) => typeof sha === 'string')
    .filter(([pr, sha]) => !approvalCovers(q, pr, sha, t.target).ok)
    .map(([pr, sha]) => ({ pr: Number(pr), sha })).sort((a, b) => a.pr - b.pr);
}
// The words an approval is pinned to: `<target>:<pr>@<sha>,…`, PRs in order.
export const shownOf = (target, heads) => `${target}:${heads.map((h) => `${h.pr}@${h.sha}`).join(',')}`;

const USAGE = 'usage: standing.mjs answer <class> | perm <class> | taken <class> "<what>" [--ticket <KEY>] [--pr <n>] | covers <pr> <head sha> <target>';

const usage = () => { console.error(USAGE); return 2; };
// What each subcommand runs, given its arguments and desk-env's exports. -> exit code
export const SUBCOMMANDS = {
  answer(rest, E) {
    if (rest.length !== 1) return usage();
    const a = E.standingAnswer(rest[0]);
    console.log(`${a.answer}\t${a.by}\t${a.why}`);
    return 0;
  },
  perm(rest, E) {
    if (rest.length !== 1) return usage();
    console.log(permOf(E.standingAnswer(rest[0])));
    return 0;
  },
  taken([cls, what, ...flags], E) {
    if (!cls || !what) return usage();
    const opt = {};
    for (let i = 0; i < flags.length; i += 2) {
      if (!['--ticket', '--pr'].includes(flags[i]) || flags[i + 1] == null) return usage();
      opt[flags[i].slice(2)] = flags[i + 1];
    }
    // Never stops the action it records: a log that cannot be written is said and passed over.
    try { if (logTaken(E.stateDir(), cls, E.standingAnswer(cls), { what, ...opt })) console.log(`taken for you: ${cls}: ${what}`); }
    catch (e) { console.error(`standing: not logged under Taken for you: ${e.message}`); }
    return 0;
  },
  covers(rest, E) {
    if (rest.length !== 3) return usage();
    const r = approvalCovers(E.readQueueOrNull(), rest[0], rest[1], rest[2]);
    (r.ok ? console.log : console.error)(r.why);
    return r.ok ? 0 : 1;
  },
};

async function cli([sub, ...rest]) {
  const E = await import('./desk-env.mjs');
  try { return (Object.hasOwn(SUBCOMMANDS, sub) ? SUBCOMMANDS[sub] : usage)(rest, E); } catch (e) { console.error(e.message); return 2; }
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
// Never a top-level await: desk-env.mjs imports this file, so awaiting its import here would leave this
// module unsettled while desk-env waits on it, and the command would exit 13.
if (isMain) cli(process.argv.slice(2)).then((code) => process.exit(code));
