// suite: standing answers (DS-1158: standing-<class> rows, the merge class's pinned batch tap, Taken for you, the prod lease)
// layer: L1
// covers: desk/bin/standing.mjs desk/bin/config-schema.mjs desk/bin/merge-lease.mjs desk/bin/digest.mjs desk-config.md
// standing.mjs's readers against stub row readers, the config schema's parse of each row, the merge
// class's pinned approval read from a queue, the Taken for you log and its digest section, and
// merge-lease.mjs prodTake against a scratch lease directory.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { answerOf, permOf, approvalCovers, tapWaiting, shownOf, logTaken, readTaken, CLASSES, PROD_CLASSES } from '../desk/bin/standing.mjs';
import { ROWS, checkRow, permValues } from '../desk/bin/config-schema.mjs';
import { prodAnswer, prodTake } from '../desk/bin/merge-lease.mjs';
import { renderPage } from '../desk/bin/digest.mjs';

let fails = 0;
const t = (name, got, want) => {
  const g = typeof got === 'string' ? got : JSON.stringify(got); const w = typeof want === 'string' ? want : JSON.stringify(want);
  const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`);
};
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const S = scratch('standing-');
const rows = (o) => ({ orUnset: (id) => o[id] ?? null, refused: (id) => PROD_CLASSES.some((c) => CLASSES[c].row === id) && o[id] === 'yes' });
const A = (cls, o) => answerOf(cls, rows(o)).answer;
const SHA1 = 'a'.repeat(40), SHA2 = 'b'.repeat(40), SHA3 = 'c'.repeat(40);

// ---- the rows: one per class, each its values, default ask in the template --------------------------
const entry = (id) => ROWS.find((e) => e.id === id);
t('rollout: one §3 row per class', Object.values(CLASSES).map((c) => !!entry(c.row) && entry(c.row).section === '3').every(Boolean), true);
t('rollout: merge and base-push take tap', ['standing-merge', 'standing-base-push'].map((k) => permValues(k).join('|')), ['yes|tap|ask|no', 'yes|tap|ask|no']);
t('rollout: undraft, ci-rerun and upload have no tap item, so take no tap', ['standing-undraft', 'standing-ci-rerun', 'standing-upload'].map((k) => checkRow(entry(k), ['tap']).errors.length), [1, 1, 1]);
const tmpl = readFileSync(join(root, 'desk-config.md'), 'utf8');
t('rollout: each row is in the template, recommended ask', Object.values(CLASSES).map((c) => new RegExp(`^\\| \`${c.row}\` \\|[^\\n]*\\| \`ask\` \\| \`TODO\` \\|$`, 'm').test(tmpl)).every(Boolean), true);
t('AC5: a prod class set to yes is refused by config', PROD_CLASSES.map((c) => checkRow(entry(CLASSES[c].row), ['yes']).errors[0]?.error ?? 'accepted'),
  PROD_CLASSES.map(() => '"yes" is refused: a production action always waits for a person, so it is `ask`, `no`, `never` or `stop`'));
t('AC5: a prod class takes ask and no', PROD_CLASSES.map((c) => permValues(CLASSES[c].row).join('|')), ['ask|no', 'ask|no']);
t('AC5: a refused yes reads as no, never yes', A('prod-deploy', { 'standing-prod-deploy': 'yes' }), 'no');
t('AC5: a prod class unset is ask', A('prod-migration', {}), 'ask');

// ---- the answer: the row where set, else the rows read before ------------------------------------------
t('unset, merge reads its two rows as before (both yes)', A('merge', { 'autopilot-merge': 'yes', 'pr-merge-green': 'yes' }), 'yes');
t('unset, merge reads its two rows as before (ask and yes)', A('merge', { 'autopilot-merge': 'ask', 'pr-merge-green': 'yes' }), 'ask');
t('unset, merge reads its two rows as before (one no)', A('merge', { 'autopilot-merge': 'no', 'pr-merge-green': 'yes' }), 'no');
t('unset, base-push reads batch-base-push unset as ask, as before', A('base-push', {}), 'ask');
t('unset, ci-rerun reads its row unset as no, as before', A('ci-rerun', {}), 'no');
t('set, the standing row alone decides', A('ci-rerun', { 'standing-ci-rerun': 'yes', 'ci-rerun': 'no' }), 'yes');
t('set to no, it outranks a legacy yes', A('upload', { 'standing-upload': 'no', 'pr-images': 'yes' }), 'no');
t('tap reads as ask to a reader of the older row', permOf(answerOf('merge', rows({ 'standing-merge': 'tap' }))), 'ask');

// ---- AC3/AC4: the merge class's approval is pinned to the batch, each head and the target ---------------
const q = { batch: 'b-1', approved: { merge: { batch: 'b-1', target: 'main', heads: { 121: SHA1, 122: SHA2 }, at: 'x', by: 'tap' } } };
t('AC3: a PR at the head approved, into the target approved, is covered', approvalCovers(q, 121, SHA1, 'main').ok, true);
t('AC4: a PR whose head moved after the tap is not covered', approvalCovers(q, 121, SHA3, 'main'), { ok: false, why: "#121's head moved from aaaaaaaaa, the head approved, to ccccccccc" });
t('AC3: another target is not covered', approvalCovers(q, 121, SHA1, 'release').ok, false);
t('AC3: another batch\'s approval is not covered', approvalCovers({ ...q, batch: 'b-2' }, 121, SHA1, 'main').ok, false);
t('AC3: a PR not shown is not covered', approvalCovers(q, 123, SHA3, 'main').ok, false);
t('decision: approved.merge=true from before this change approves no head', approvalCovers({ batch: 'b-1', approved: { merge: true } }, 121, SHA1, 'main').ok, false);
const tq = { ...q, merge_tap: { target: 'main', heads: { 121: SHA3, 122: SHA2, 124: SHA1 } } };
t('AC4: the tap item lists only what the approval does not cover', tapWaiting(tq), [{ pr: 121, sha: SHA3 }, { pr: 124, sha: SHA1 }]);
t('the words an approval is pinned to', shownOf('main', tapWaiting(tq)), `main:121@${SHA3},124@${SHA1}`);

// (queue.mjs tap-merge and approve-batch run against a real driver loop in test_merge_driver_approval.sh.)

// ---- AC1: Taken for you --------------------------------------------------------------------------------
const st = join(S, 'taken');
t('AC1: an action under the row at yes is logged', logTaken(st, 'merge', { answer: 'yes', by: 'row' }, { what: 'merged #9 at aaaaaaaaa into main', pr: 9, ticket: 'T-9', at: '2026-12-04T10:00:00Z' }), true);
t('an action under the older rows at yes is not', logTaken(st, 'merge', { answer: 'yes', by: 'legacy' }, { what: 'x' }), false);
t('AC1: the log reads back', readTaken(st).map((k) => `${k.class} ${k.ticket} ${k.pr} ${k.what}`), ['merge T-9 9 merged #9 at aaaaaaaaa into main']);
const page = renderPage({ slot: '2026-12-04T17:00', since: null, groups: [{ slug: 'acme__widgets', questions: [], decisions: [], takenForYou: readTaken(st) }], bin: '/b', leversPage: null });
t('AC1: the digest lists it under Taken for you', page.includes('### Taken for you\n\n- `T-9` merge: merged #9 at aaaaaaaaa into main · 2026-12-04T10:00:00Z'), true);

// ---- AC6: an approved production action holds the prod lease ---------------------------------------------
// ps stubbed as this process alive, so the suite starts no process (an L1 suite; on Linux leases.mjs
// reads /proc and never calls it).
const psStub = () => [{ pid: process.pid, ppid: 1, stat: 'S', lstart: 'Fri Dec  4 10:00:00 2026', args: 'node' }];
const leaseEnv = { machineValue: (k) => (k === 'lease-kinds' ? 'prod=off' : null), testLockSlots: () => 1, psRows: psStub };
const dir = join(S, 'leases'); mkdirSync(dir, { recursive: true });
const ask = { answer: 'ask', by: 'default', why: 'config §3 standing-prod-deploy is unset, which is ask' };
const take = (o) => prodTake({ cls: 'prod-deploy', answer: ask, approved: true, worker: false, repo: 'acme/widgets', by: 'ben', pid: process.pid, ttl: 60, wait: 0, env: leaseEnv, dir, ...o });
t('AC6: not approved, nothing runs', take({ approved: false }).code, 3);
t('AC6: a worker never runs one', take({ worker: true }).code, 3);
t('AC5: at no, nothing runs', take({ answer: { answer: 'no', why: 'config §3 standing-prod-deploy is "no"' } }).code, 3);
const first = take();
t('AC6: approved, it holds the prod lease, even with the kind set off', `${first.code} ${!!first.lease}`, '0 true');
const second = take({ cls: 'prod-migration' });
t('AC6: a second production action in the repo waits for it', `${second.code} ${second.lease}`, '3 null');

// ---- the hand-run prod reads the --repo target's own row, never the invoking checkout's -----------------
const cfgRoot = join(S, 'config');
const repoCfg = (slug, value) => {
  mkdirSync(join(cfgRoot, 'repos', slug), { recursive: true });
  writeFileSync(join(cfgRoot, 'repos', slug, 'config.md'), tmpl.replace(/^(\| `standing-prod-deploy` \|[^\n]*\| `ask` \| )`TODO`( \|)$/m, `$1\`${value}\`$2`));
};
repoCfg('acme__one', 'ask'); repoCfg('acme__two', 'no');
const E = await import('../desk/bin/desk-env.mjs');
const pa = (repo) => prodAnswer('prod-deploy', repo, E, cfgRoot);
t('prod: the target repo at ask reads ask', pa('acme/one').answer, 'ask');
t('prod: the target repo at no reads no, whatever the caller\'s row says', pa('Acme/Two').answer, 'no');
const none = pa('acme/three');
t('prod: a target with no desk config refuses', `${none.answer} ${none.why.includes('has no desk config')}`, 'no true');
t('prod: so the action is refused', take({ answer: pa('acme/two') }).code, 3);

process.exit(fails ? 1 : 0);
