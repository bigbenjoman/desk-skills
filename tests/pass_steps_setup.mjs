// The pass's undraft and fix tries steps, run through the generator runner against stub handlers: the
// snapshot each decides on, its quiet readers, and a driver. A suite names only what its case changes.
// Nothing here starts a process or reads a file. A suite that sets the environment desk's modules read as
// they load imports this after it does.
import { decideFixTries } from '../desk/bin/pass/fix-tries.mjs';
import { runSteps } from '../desk/bin/pass/run-phase.mjs';

export const ALL_ZERO = 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0';
const quietMoves = () => ({ carry: () => false, scope: () => null, baseMerge: () => false });
const GATE = { required: ['tests'], advisory: [] };
// Each handler answers from `answers` (a value, or a function of the action), else as `quiet` does.
const run = (name, decide, s, types, answers, quiet) => {
  const handlers = Object.fromEntries([...types, ...Object.keys(answers)].map((type) => [type, (a) => {
    if (!Object.hasOwn(answers, type)) return quiet(type, a);
    return typeof answers[type] === 'function' ? answers[type](a) : answers[type];
  }]));
  const report = { failed: [] };
  const actions = runSteps({ name, snapshot: () => s, decide, handlers, report });
  return { actions, failed: report.failed };
};

// ---- the undraft step
export const undraftSnap = (drafts, fields = {}) => ({
  drafts, spine: null, dry: false, at: '2026-11-19T12:00:00.000Z', repo: 'o/r', base: 'main',
  cfg: { perm: 'yes', permKey: 'pr-ready', approved: false, rerun: 'yes', localReview: '/desk-review', clean: ALL_ZERO, judgement: 'no', conflictUnreviewed: 'no', conflictReviewed: 'no', handle: 'ben', required: ['tests'], advisory: [], stateChecks: [], builds: [], evidence: null, upload: 'no' },
  gates: GATE, evidenceErrors: null, buildErrors: [], fixRowErrors: [], clearsRows: {}, failureClass: false,
  gatedByReviewer: () => false,
  reads: {
    untriggered: () => ({}), runOf: () => null, fault: () => null, stale: () => ({}),
    baseMoves: () => ({ ...quietMoves(), behind: () => null }),
    driver: () => ({ reruns: () => 0, rerunsOk: () => 0, cancels: () => 0, cooledDown: true }),
    built: () => null, evidenceRun: () => null, missingShots: () => [], shotDir: () => '/state/images/A', baseReads: () => ({}),
    reviewComments: () => ({ comments: [] }),
  },
  ...fields,
});
const UNDRAFT_READS = { 'pr-close': { ok: true, out: '' }, 'pr-reopen': { ok: true, out: '' }, fetch: true, 'child-renames': [], events: { hold: null }, 'first-pr': null, 'pr-view': null, 'pr-files': [], 'conflict-files': null, 'base-at': null, ready: { ok: true, out: '' }, comment: { ok: true, out: '' }, 'update-branch': { ok: true, out: '' } };
const RECS = ['cancel', 'build', 'rebuilt', 'evidence'];
const UNDRAFT_WRITES = ['set', 'report', 'out', 'set-batch', 'apply-fix', 'take', 'gate-hold', 'upload', 'rerun-draft', 'carried', 'record-carry', 'verdict-read', 'note', 'undraft-error', 'evidence-failures', 'body-note', 'forget-tries'];
// `decide`: decideUndraft, or another decision of pass/undraft.mjs.   -> { actions, failed: the runner's report }
export const driveUndraft = (decide, s, answers = {}) => run('undraft', decide, s, [...Object.keys(UNDRAFT_READS), ...RECS, ...UNDRAFT_WRITES], answers,
  (type, a) => (RECS.includes(type) ? a.rec : UNDRAFT_READS[type]));

// ---- the fix tries step
// undrafted: [[ticket, its PR's status]]
export const fixSnap = (undrafted, fields = {}) => ({
  undrafted: undrafted.map(([t, s]) => ({ t, s })), rowErrors: [], dry: false, base: 'main', reviewer: null, gate: GATE, stateChecks: [],
  conflictRows: {}, feedbackFirst: true, judgement: 'yes', ...fields,
});
// What the step's `reads` handler answers for a quiet PR, over the ctx fixCall reads.
export const fixReads = (ctx, over = {}) => ({ ctx, baseMerge: () => false, moves: quietMoves, comments: () => [], atHead: () => null, posted: () => true, ...over });
const FIX_READS = { 'human-seen': false, 'settle-worked': [], 'fix-commits': [], 'answer-addressed': [] };
const FIX_TYPES = ['conflict-files', 'note-conflict', 'feedback', 'check-build', 'pr-body', 'sweep-redo', 'tries-usd', 'set', 'report', 'out', 'gate-hold', 'apply', 'external-seen', 'external-wait', 'judge', 'repeat-log'];
// `answers.reads` is the step's reads, which every PR past its first checks needs.
export const driveFixTries = (s, answers) => run('fix tries', decideFixTries, s, [...Object.keys(FIX_READS), ...FIX_TYPES], answers, (type) => FIX_READS[type] ?? null);
