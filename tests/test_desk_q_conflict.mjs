// suite: a PR in conflict with no conflict try left needs you whatever else holds it, and one with a try left does not (DS-2087)
// layer: L1
// covers: desk/bin/desk-q-conflict.mjs
import { scratch } from './scratch.mjs';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// HOME and every desk path point into the scratch dir before any desk module loads.
const T = scratch('desk-q-conflict-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: join(T, 'cfg') });
mkdirSync(join(T, 'home'), { recursive: true });

const { prNeed, prWhy, segText, shownState } = await import('../desk/bin/desk-q-model.mjs');
const { conflictFix } = await import('../desk/bin/fix-tries.mjs');
const { fixTryQuote } = await import('../desk/bin/pass/shared.mjs');
const { sendFixTry } = await import('../desk/bin/pass/fix-tries-run.mjs');
const { conflictLeft } = await import('../desk/bin/desk-q-conflict.mjs');

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const CTX = { base: 'main', required: [], advisory: [], merges: true, rerunsRun: true };
// A conflict try as the pass records it (fixTryQuote), sent for src/cart.ts; `more` changes the record.
const tried = (head, { files = ['src/cart.ts'], ...more } = {}) => ({ try: 1, head, kind: 'conflict', what: 'conflicts with main', ...fixTryQuote({ kind: 'conflict', pr: 55, base: 'main', files }), ...more });
// Ticket SH-5, done, its open PR #55 in conflict at head h2; `ps` changes the PR's status, `more` the ticket.
const ticket = (fix_tries, more = {}, ps = {}) => ({ key: 'SH-5', state: 'done', result: { pr: 55 }, fix_tries, ...more,
  pr_status: { pr: 55, state: 'OPEN', isDraft: false, mergeable: 'CONFLICTING', mergeState: 'DIRTY', head: 'h2', checks: [], at: '2026-12-28T10:00:00Z', ...ps } });
const need = (x, ctx = CTX) => { const q = { tickets: { [x.key]: x } }; return `${shownState(q, x, ctx)}: ${segText(prNeed(q, x, ctx, null).segs)}`; };
const code = (x) => prWhy({ q: { tickets: { [x.key]: x } }, ctx: CTX }, x)?.code;
const SPENT = 'needs: still in conflict with main after 1 fix try: src/cart.ts';
const atHead = [tried('h2')];

// None left: both tries made, one made at this head, or the repair cap reached by tries that each worked.
t('both tries made', need(ticket([tried('h0'), tried('h1', { try: 2 })])), 'needs: still in conflict with main after 2 fix tries: src/cart.ts');
t('one try made at the PR\'s own head', need(ticket(atHead)), SPENT);
const worked = ['a', 'b', 'c', 'd', 'e'].map((x, i) => tried(`h${x}`, { try: i + 1, base_sha: `b${x}`, merge_base: `m${x}` }));
t('five repairs that each worked', need(ticket(worked)), 'needs: still in conflict with main after 5 repairs, the most one PR gets: src/cart.ts');
t('no try recorded its files', need(ticket([tried('h2', { files: null })])), 'needs: still in conflict with main after 1 fix try');
// The try the pass itself makes and writes on the ticket, once its worker has finished and `fix` holds a later review try.
const sent = ticket([]);
sendFixTry(sent, conflictFix(sent, { pr: 55, head: 'h2', base: 'main', files: ['src/cart.ts'] }).fix, { at: '2026-12-28T09:00:00Z', requeue: () => null,
  set: (...pairs) => { for (const p of pairs) { const at = p.indexOf('='); sent[p.slice(0, at)] = JSON.parse(p.slice(at + 1)); } return null; } });
const later = { fix: { try: 1, of: 2, pr: 55, kind: 'rereview', finished: '2026-12-28T09:30:00Z' } };
t('a try the pass wrote names its file, for the rows and the audit', `${need({ ...sent, ...later })} | ${conflictLeft({ ...sent, ...later })}`, `${SPENT} | src/cart.ts`);
// One recorded before the pass kept its files: `fix` still holds them while it is that try.
const unnamed = [tried('h2', { files: null })];
t('a try recorded with no files is named from the ticket\'s fix', need(ticket(unnamed, { fix: { try: 1, of: 2, pr: 55, kind: 'conflict', files: ['src/cart.ts'], finished: '2026-12-28T09:30:00Z' } })), SPENT);
// The last one made, though not marked finished yet: no try comes after it.
const inFlight = { fix: { try: 2, of: 2, pr: 55, kind: 'conflict' } };
t('the last conflict try still in flight', need(ticket([tried('h0'), tried('h2', { try: 2 })], inFlight)), 'needs: still in conflict with main after 2 fix tries: src/cart.ts');
const CAPPED = 'needs: still in conflict with main after 5 repairs, the most one PR gets: src/cart.ts';
t('the fifth repair still in flight', need(ticket(worked, inFlight)), CAPPED);
t('its reason is the conflict\'s', code(ticket(atHead)), 'conflict');

// Whatever else would show the PR merging or waiting never hides it.
const draft = { isDraft: true };
const undraft = (call, why) => ({ undraft: { call, why, action: null, pr: 55, sha: 'h2' } });
const beside = {
  'a reviewer check that holds it': [{ gate_hold: { head: 'h2' } }],
  'review feedback a worker would take': [{ merge_blocked: 'review feedback: src/a.ts: rename this' }],
  'a draft whose checks are running': [undraft('wait', 'checks are still running'), draft],
  'a draft GitHub is still reading': [undraft('wait', 'GitHub has not said whether it conflicts'), draft],
  'a draft ready to come out': [undraft('ready', 'clean and green'), draft],
  'a draft recorded in conflict': [undraft('conflict', 'it has a merge conflict with its base'), draft],
  'a draft held until another PR merges': [{ ...undraft('held', 'it was put back to draft'), draft_hold: { pr: 55, repo: 'acme/shop', n: 54, reason: 'after #54', at: '2026-12-28T09:00:00Z' } }, draft],
};
for (const [what, [more, ps]] of Object.entries(beside)) t(`beside ${what}`, need(ticket(atHead, more, ps)), SPENT);
// Nor while the last repair is still in flight; one in flight with another after it leaves each as it was.
// Under the progress budget a sixth try is left for other kinds, so review feedback still goes to a worker.
const BUDGET = { ...CTX, levers: { on: ['progress-budget'], unknown: [] } };
for (const [what, [more, ps]] of Object.entries(beside)) {
  t(`the fifth repair in flight, beside ${what}`, need(ticket(worked, { ...inFlight, ...more }, ps), BUDGET), CAPPED);
  t(`a first try in flight, beside ${what}, is not yet the person's`, /^needs/.test(need(ticket(atHead, { ...inFlight, ...more }, ps))), false);
}

// A step already the person's keeps its reason, and gains what it leaves out.
const stuck = (why) => ticket(atHead, { stuck: { why, head: 'h2' } });
t('stuck on its review: the conflict is said after it', need(stuck('review not clean after 2 fix tries')), 'needs: review not clean after 2 fix tries · still in conflict with main after 1 fix try: src/cart.ts');
t('and its reason stays the review\'s', code(stuck('review not clean after 2 fix tries')), 'stuck');
t('stuck on the conflict with no file named: the files are said after it', need(stuck('still in conflict with main after 1 fix try')), 'needs: still in conflict with main after 1 fix try · conflicts in src/cart.ts');
t('stuck on the conflict naming its file: said once', need(stuck('still in conflict with main after 1 fix try: src/cart.ts')), SPENT);

// Negative controls: a try left, a try in flight, and no conflict at all each read as they did.
const next = (n) => `merging: merge conflict with main · the next pass sends it to a worker, try ${n} of 2`;
t('no try made yet', need(ticket([])), next(1));
t('one try, made at an older head', need(ticket([tried('h1')])), next(2));
t('tries of other kinds at this head', need(ticket([tried('h1', { kind: 'checks' }), tried('h2', { kind: 'review' })])), next(1));
t('a conflict try still in flight', need(ticket(atHead, { fix: { try: 1, of: 2, pr: 55, kind: 'conflict' } })), next(2));
const green = { mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [{ name: 'tests', status: 'completed', conclusion: 'success' }] };
t('no conflict, its tries spent on an earlier one', need(ticket(atHead, {}, green)), 'merging: 1 check passed · merges at the next pass');

console.log(fails ? `${fails} failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
