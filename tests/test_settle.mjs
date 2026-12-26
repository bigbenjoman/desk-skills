// suite: pass phase: settle verbs (release a hold whose blockers landed, close a superseded desk PR, mirror Blocked by lines as links, adopt the containing one of two desk PRs, remove finished worktrees), run by reconcile
// layer: L2
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideReconcile, ruleModes } from '../desk/bin/pass/reconcile.mjs';
import { settleModes, releaseLanded, closeSuperseded, linkMirror, sweepRedo, sweepMarker, adoptPr, headContains, dropWorktree, keepDoneBy, worktreeRead, removeFinished, supersedingPr,
  blockedByLines, issueOf, SETTLE_ROWS, RELEASE_LANDED, CLOSE_SUPERSEDED, LINK_MIRROR, SWEEP_REDO, ADOPT_PR, DROP_WORKTREE, MIRROR_EVERY_MS, MIRROR_WALK_MAX } from '../desk/bin/pass/settle.mjs';
import { dirUsers, usersText } from '../desk/bin/suite-wait.mjs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { DESK_PR_FENCE } from '../desk/bin/pass/ticketless-prs.mjs';
import { deciderSettings } from '../desk/bin/decider.mjs';
import { HELD_PREFIX } from '../desk/bin/batch-state.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const at = (ms = 0) => new Date(NOW + ms).toISOString();
const byKey = (...ts) => Object.fromEntries(ts.map((x) => [x.key, x]));
// Reconcile's own rules at `master`, each settle verb at `rows[id]`.
const modes = (master, rows = {}) => ({ ...ruleModes((id) => (id === 'auto-reconcile' ? master : null)), ...settleModes((id) => rows[id]) });
const snap = (tickets, more = {}) => ({ tickets, triage: {}, modes: modes('off', { [RELEASE_LANDED]: 'on', [CLOSE_SUPERSEDED]: 'on' }), ledger: null, passAt: at(), base: 'main',
  trackerKeys: new Set(), ticketPattern: 'AB-[0-9]+', stepPutOffs: [], prs: [], handle: 'desk-bot', repo: 'o/r', closeGrant: 'yes', ...more });

const READS = { landed: { landed: false, onBase: false, open: [] }, 'merged-pr': { pr: null }, tracker: 'indeterminate', evidence: { head: null, base: null },
  'pr-state': { state: 'MERGED', mergedAt: at(-1000) }, worktree: null, issue: null, contains: null, settle: true, note: undefined, wait: undefined, failed: undefined,
  ledger: undefined, 'edge-owner': { owner: 'desk', outside: false } };
function run(s, answers = {}) {
  const handlers = Object.fromEntries(Object.keys(READS).map((type) => [type, (a) => {
    const v = Object.hasOwn(answers, type) ? answers[type] : READS[type];
    return typeof v === 'function' ? v(a) : v;
  }]));
  const actions = runSteps({ name: 'reconcile', snapshot: () => s, decide: decideReconcile, handlers, report: { failed: [] } });
  return { actions, settles: actions.filter((a) => a.type === 'settle'), notes: actions.filter((a) => a.type === 'note'),
    waits: actions.filter((a) => a.type === 'wait'), reads: actions.filter((a) => a.type === 'pr-state'), contains: actions.filter((a) => a.type === 'contains'), ledger: actions.find((a) => a.type === 'ledger')?.ledger };
}
const verbs = (r) => j(r.settles.map((a) => [a.key, a.verb]));

// ---- the rows ----
t('each verb has its own row, unset off', j(settleModes(() => null)), j(Object.fromEntries(SETTLE_ROWS.map((r) => [r, 'off']))));
t('a row reads off, shadow or on', settleModes((id) => (id === RELEASE_LANDED ? 'Shadow' : 'maybe'))[RELEASE_LANDED], 'shadow');
t('anything else is off', settleModes(() => 'maybe')[CLOSE_SUPERSEDED], 'off');
t('every verb has an id, preconditions, act and undo', [releaseLanded, closeSuperseded, linkMirror, sweepRedo, adoptPr, dropWorktree].every((v) => SETTLE_ROWS.includes(v.id)
  && ['preconditions', 'act', 'undo'].every((k) => typeof v[k] === 'function')), true);

// ---- release a landed hold ----
const held = (key, by, more = {}) => ({ key, state: 'parked', park: { question: `${HELD_PREFIX}: blocked by ${by}` }, held_by: by, ...more });
const merged = (key) => ({ key, state: 'done', merged_at: at(-1000) });
{
  // AC1
  const s = snap(byKey(held('AB-1', 'AB-2|AB-3'), merged('AB-2'), merged('AB-3')));
  const r = run(s);
  t('AC1 a hold whose every blocker landed is released', verbs(r), j([['AB-1', 'release']]));
  t('AC1 under the settle verb, whatever the reconcile master says', r.settles[0].rule, RELEASE_LANDED);
  t('AC1 with a decision entry, which the digest lists under Taken for you', j([r.settles[0].question, r.settles[0].option, r.settles[0].category]),
    j(['AB-1 was held behind AB-2, AB-3, and AB-2, AB-3 landed on main: release it?', 'release it', 'engineering']));
  t('AC1 logged with how to undo it', r.settles[0].did, 'hold released: AB-2, AB-3 landed on main (undo: queue.mjs hold AB-1 AB-2 AB-3)');

  // AC2
  const one = snap(byKey(held('AB-1', 'AB-2|AB-3'), merged('AB-2'), { key: 'AB-3', state: 'queued' }));
  const kept = run(one);
  t('AC2 one blocker not landed keeps the hold', verbs(kept), '[]');
  t('AC2 and the unmet blocker is named in the log', j(kept.notes.map((n) => n.line)), j(['hold kept: AB-3 has not landed on main']));
  t('AC2 named once, not every pass', run({ ...one, ledger: kept.ledger }).notes.length, 0);
  const outside = snap(byKey(held('AB-1', 'AB-9')), { triage: { 'AB-1': { blockers: [{ key: 'AB-9', category: 'indeterminate' }] } } });
  t('AC2 a blocker outside the batch that is not on the base holds and is named', j(run(outside).notes.map((n) => n.line)), j(['hold kept: AB-9 has not landed on main']));
  t('AC2 one outside the batch on the base releases it', verbs(run(outside, { landed: { landed: false, onBase: true, open: [] } })), j([['AB-1', 'release']]));
  const away = run(snap(byKey(held('AB-1', 'AB-2|AB-9', { held_outside: 'AB-9' }), merged('AB-2')), { triage: outside.triage }), { landed: { landed: false, onBase: true, open: [] } });
  t('a hold on a blocker in no batch is undone by a set, which queue.mjs hold would refuse', away.settles[0].undo,
    `queue.mjs set AB-1 state=parked "held_by=AB-2|AB-9" "held_outside=AB-9" park.kind=hold "park.question=${HELD_PREFIX}: blocked by AB-2, AB-9"`);
  t('a precondition: a ticket held behind no blocker', releaseLanded.preconditions({ key: 'AB-1', blockers: [], base: 'main' }).why, 'AB-1 is held behind no blocker');
  t('a precondition: a blocker left unread', releaseLanded.preconditions({ key: 'AB-1', blockers: [{ key: 'AB-2', landed: null }], base: 'main' }).why, 'AB-2 has not landed on main (not read)');

  // AC6: held again by a person, the ticket was written after the release
  const reheld = (by = 'AB-2|AB-3') => snap(byKey(held('AB-1', by, { updated_at: at(30000) }), merged('AB-2'), merged('AB-3')));
  const again = run({ ...reheld(), ledger: r.ledger, passAt: at(60000) });
  t('AC6 released once and held again behind the same blockers, it is not released again', verbs(again), '[]');
  t('AC6 a release whose queue write was lost (the ticket unwritten since) runs again', verbs(run({ ...s, ledger: r.ledger, passAt: at(60000) })), j([['AB-1', 'release']]));
  t('AC6 and says why once', j(again.notes.map((n) => n.line.replace(/ at \S+ /, ' at <t> '))), j(['hold kept: it was released behind AB-2, AB-3 at <t> and held again since, so it is not released again']));
  t('AC6 held behind other blockers, it is released', verbs(run({ ...snap(byKey(held('AB-1', 'AB-2'), merged('AB-2'))), ledger: r.ledger })), j([['AB-1', 'release']]));
  t('AC6 a refused release runs again', verbs(run({ ...s, ledger: run(s, { settle: false }).ledger })), j([['AB-1', 'release']]));
  const later = run({ ...reheld(), ledger: r.ledger, passAt: at(90 * 24 * 3600 * 1000) });
  t('AC6 nor months later, after what was said has aged out', j([verbs(later), Object.keys(later.ledger.ran).length]), j(['[]', 1]));
  t('AC6 its blockers in another order are the same state', verbs(run({ ...reheld('AB-3|AB-2'), ledger: r.ledger })), '[]');
  t('what it did is forgotten once its ticket leaves the queue', Object.keys(run({ ...snap(byKey(merged('AB-2'))), ledger: r.ledger }).ledger.ran).length, 0);

  const shadow = run(snap(s.tickets, { modes: modes('off', { [RELEASE_LANDED]: 'shadow' }) }));
  t('shadow: one would-do line and nothing done', j([shadow.settles.length, shadow.settles[0].shadow, shadow.settles[0].would]),
    j([1, true, 'would release its hold: AB-2, AB-3 landed on main (undo: queue.mjs hold AB-1 AB-2 AB-3)']));
  t('off: the reconcile rule releases it as before', run(snap(s.tickets, { modes: modes('on') })).settles[0].rule, 'reconcile-landed-hold');
  t('off, with reconcile off too: nothing is read', run(snap(s.tickets, { modes: modes('off') })).actions.length, 1);

  // DS-1140: under wait-graph-dead-roots, who moves each landed blocker next decides whether the pass may release it.
  const owners = (m) => ({ 'edge-owner': (a) => m[a.blocker] ?? { owner: 'desk', outside: false } });
  const onRow = { ...s, deadRoots: 'on' };
  const desk = run(onRow);
  t('DS-1140 AC3 a desk-owned edge whose preconditions hold is released through the settle step', j(desk.settles.map((a) => [a.key, a.verb, a.rule])), j([['AB-1', 'release', RELEASE_LANDED]]));
  t('DS-1140 AC3 each blocker\'s owner is read', desk.actions.filter((a) => a.type === 'edge-owner').map((a) => a.blocker).join(','), 'AB-2,AB-3');
  const ben = run(onRow, owners({ 'AB-3': { owner: 'person', outside: false } }));
  t('DS-1140 AC4 a person-owned edge is never released', verbs(ben), '[]');
  t('DS-1140 AC4 and the pass says why, once', j(ben.notes.map((n) => n.line)), j(['hold kept: a person moves AB-3 next in the wait graph, so the pass never releases AB-1 from it']));
  t('DS-1140 AC4 nor on the next pass', verbs(run({ ...onRow, ledger: ben.ledger }, owners({ 'AB-3': { owner: 'person', outside: false } }))), '[]');
  t('DS-1140 AC4 nor under the reconcile rule', verbs(run({ ...onRow, modes: modes('on') }, owners({ 'AB-3': { owner: 'person', outside: false } }))), '[]');
  t('DS-1140 an owner the graph could not read keeps the hold', verbs(run(onRow, { 'edge-owner': null })), '[]');
  t('DS-1140 an outside blocker assigned to the person that has landed has no move left: released',
    verbs(run(onRow, owners({ 'AB-3': { owner: 'person', outside: true } }))), j([['AB-1', 'release']]));
  const shadowEdge = run({ ...s, deadRoots: 'shadow' }, owners({ 'AB-3': { owner: 'person', outside: false } }));
  t('DS-1140 shadow: the person\'s edge is released as before, and the pass says it would have kept it',
    j([verbs(shadowEdge), shadowEdge.notes.map((n) => n.line)]),
    j([j([['AB-1', 'release']]), ['(shadow wait-graph-dead-roots) would keep the hold: a person moves AB-3 next in the wait graph, so the pass never releases AB-1 from it']]));
  t('DS-1140 off: no owner is read', run(s).actions.filter((a) => a.type === 'edge-owner').length, 0);
}

// ---- close a superseded PR ----
const DESK_BODY = `${DESK_PR_FENCE}\nbody`;
const pr = (n, more = {}) => ({ number: n, title: `feat: AB-1 thing`, headRefName: 'feat/AB-1-thing', headRefOid: 'a'.repeat(40), baseRefName: 'main',
  body: DESK_BODY, author: { login: 'desk-bot' }, createdAt: at(-5000), ...more });
const doneBy = (more = {}) => ({ key: 'AB-1', state: 'done', branch: 'feat/AB-1-thing', done_by: { pr: 20, why: 'a person merged it' }, ...more });
{
  // AC3
  const s = snap(byKey(doneBy()), { prs: [pr(10)] });
  const r = run(s);
  t('AC3 a desk PR a merged PR for the same ticket supersedes is closed', verbs(r), j([['AB-1', 'close']]));
  t('AC3 the superseding PR is read as it is now', j(r.reads.map((a) => a.pr)), j([20]));
  t('AC3 with a comment saying how to reopen it', r.settles[0].comment.includes('To reopen it: `gh pr reopen 10 --repo o/r`'), true);
  t('AC3 naming the PR that merged', r.settles[0].comment.startsWith(`desk is closing this PR unmerged: PR #20 for AB-1 merged at ${at(-1000)} and supersedes it.`), true);
  t('AC3 logged with how to undo it', r.settles[0].did, 'PR #10 closed unmerged: PR #20 for AB-1 merged and supersedes it (undo: gh pr reopen 10 --repo o/r)');
  t('AC3 a recorded merge of its own supersedes it too', supersedingPr({ merged_pr: [{ pr: 7 }, 8] }, 10, 'o/r'), 8);
  t('AC3 the open PR is never its own superseder', supersedingPr({ merged_pr: [10] }, 10, 'o/r'), null);
  t('AC3 nor is a merge kept from another repo, whose number here is another PR', supersedingPr({ merged_pr: [8, { pr: 9, url: 'https://github.com/x/y/pull/9' }] }, 10, 'o/r'), 8);
  t('AC3 a merge kept with this repo\'s url counts', supersedingPr({ merged_pr: [{ pr: 9, url: 'https://github.com/O/r/pull/9' }] }, 10, 'o/r'), 9);
  const shipped = { result: { pr: 12 }, pr_status: { pr: 12, url: 'https://github.com/o/r/pull/12', state: 'MERGED' } };
  t('AC3 a replacement shipped outside its worker (its own result.pr) supersedes it', supersedingPr(shipped, 10, 'o/r'), 12);
  t('AC3 but not where its status names another repo', supersedingPr({ ...shipped, pr_status: { ...shipped.pr_status, url: 'https://github.com/x/y/pull/12' } }, 10, 'o/r'), null);

  // AC4
  const ask = run({ ...s, closeGrant: 'ask' });
  t('AC4 at ask nothing is closed', ask.settles.length, 0);
  t('AC4 one item is raised for the person', j(ask.waits.map((w) => [w.key, w.cause])), j([['AB-1', 'grant']]));
  t('AC4 naming the PR and its close command', ask.waits[0].line.includes('PR #10 is superseded') && ask.waits[0].line.includes('gh pr close 10 --repo o/r'), true);
  t('AC4 and again next pass while it stays open', run({ ...s, closeGrant: 'ask', ledger: ask.ledger }).waits.length, 1);
  const no = run({ ...s, closeGrant: 'no' });
  t('at no nothing is closed or raised, and it is logged once', j([no.settles.length, no.waits.length, no.notes.map((n) => n.line)]),
    j([0, 0, ['PR #10 not closed: PR #20 for AB-1 merged and supersedes it, but config §3 pr-close-superseded is no']]));

  // AC5, one fixture per precondition that can fail
  const unmet = (name, more, answers, why) => {
    const x = run({ ...s, ...more }, answers);
    t(`AC5 ${name}: not closed`, x.settles.length + x.waits.length, 0);
    t(`AC5 ${name}: the failed precondition is logged`, j(x.notes.map((n) => n.line)), j([`PR #10 not closed: ${why}`]));
  };
  unmet('not desk-fenced', { prs: [pr(10, { body: 'a person wrote this' })] }, {}, 'PR #10 carries no desk fence, so a person may have opened it');
  unmet('opened by another account', { prs: [pr(10, { author: { login: 'someone' } })] }, {}, "PR #10 was opened by someone, not by desk's account");
  unmet('into another base', { prs: [pr(10, { baseRefName: 'release' })] }, {}, 'PR #10 is into release, not main');
  unmet('superseding PR still open', {}, { 'pr-state': { state: 'OPEN', mergedAt: null } }, 'PR #20, which would supersede it, has not merged (it is open)');
  unmet('superseding PR closed unmerged', {}, { 'pr-state': { state: 'CLOSED', mergedAt: null } }, 'PR #20, which would supersede it, has not merged (it is closed)');
  unmet('superseding PR unread', {}, { 'pr-state': null }, 'PR #20, which would supersede it, has not merged (it could not be read)');
  unmet('times unread', { prs: [pr(10, { createdAt: null })] }, {}, 'when PR #10 opened or PR #20 merged could not be read');
  unmet('opened after the merge', { prs: [pr(10, { createdAt: at(-10) })] }, {}, 'PR #10 was opened after PR #20 merged, so it is later work');
  unmet('a worker running', { tickets: byKey(doneBy({ state: 'running' })) }, {}, 'a worker is running on AB-1');
  unmet('a fix try pending', { tickets: byKey(doneBy({ fix: { kind: 'review', pr: 10 } })) }, {}, 'a fix try on PR #10 is still to run');
  t('AC5 each failure is logged once', run({ ...s, prs: [pr(10, { body: '' })], ledger: run({ ...s, prs: [pr(10, { body: '' })] }).ledger }).notes.length, 0);
  t('a PR no ticket here owns is not read', run({ ...s, prs: [pr(10, { title: 'other', headRefName: 'feat/other' })] }).reads.length, 0);
  const elsewhere = { key: 'AB-1', state: 'done', branch: 'feat/AB-1-thing', merged_pr: [8], result: { pr: 10 }, pr_status: { pr: 10, url: 'https://github.com/x/y/pull/10', state: 'MERGED' } };
  t('nor one whose number the ticket recorded for another repo\'s PR', run({ ...s, tickets: byKey(elsewhere), prs: [pr(10, { title: 'other', headRefName: 'feat/other' })] }).reads.length, 0);
  t('nor one that only names the key in its title', run({ ...s, prs: [pr(10, { title: 'feat: AB-2 builds on AB-1', headRefName: 'feat/AB-2-more' })] }).reads.length, 0);
  t('a PR on a branch naming its key is its own', run({ ...s, tickets: byKey(doneBy({ branch: null })), prs: [pr(10, { headRefName: 'fix/AB-1-again' })] }).settles.length, 1);
  t('a ticket with nothing merged supersedes nothing', run({ ...s, tickets: byKey({ key: 'AB-1', state: 'triaged', branch: 'feat/AB-1-thing' }) }).reads.length, 0);

  // AC6
  const again = run({ ...s, ledger: r.ledger, passAt: at(60000) });
  t('AC6 closed once at this head, it is not closed again (reopened by a person)', j([again.settles.length, again.reads.length]), j([0, 0]));
  t('AC6 a new head is another state', verbs(run({ ...s, prs: [pr(10, { headRefOid: 'b'.repeat(40) })], ledger: r.ledger })), j([['AB-1', 'close']]));
  t('AC6 a reopened PR is not closed again months later', run({ ...s, ledger: r.ledger, passAt: at(90 * 24 * 3600 * 1000) }).settles.length, 0);

  const shadow = run({ ...s, modes: modes('off', { [CLOSE_SUPERSEDED]: 'shadow' }), closeGrant: 'ask' });
  t('shadow: one would-do line, whatever §3 says, and nothing raised', j([shadow.settles.length, shadow.settles[0].shadow, shadow.waits.length]), j([1, true, 0]));
  t('off: no PR is read', run({ ...s, modes: modes('off', { [RELEASE_LANDED]: 'on' }) }).reads.length, 0);
}

// ---- DS-1116 remove a finished ticket's worktree, on git fixtures ----
{
  const dir = realpathSync(scratch('settle-wt-'));
  const g = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const main = join(dir, 'main');
  const wts = join(dir, 'worktrees');
  g(dir, 'init', '-q', '--bare', 'origin.git');
  g(dir, 'init', '-q', '-b', 'main', 'main');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) g(main, 'config', k, v);
  g(main, 'remote', 'add', 'origin', join(dir, 'origin.git'));
  writeFileSync(join(main, 'a.txt'), 'a\n');
  g(main, 'add', 'a.txt'); g(main, 'commit', '-q', '-m', 'base'); g(main, 'push', '-q', 'origin', 'main');
  // A worktree on its own branch, its commit pushed.
  const worktree = (key) => {
    const wt = join(wts, key);
    g(main, 'worktree', 'add', '-q', '-b', `feat/${key}-x`, wt, 'main');
    writeFileSync(join(wt, 'b.txt'), `${key}\n`);
    g(wt, 'add', 'b.txt'); g(wt, 'commit', '-q', '-m', `${key} work`); g(wt, 'push', '-q', 'origin', `feat/${key}-x`);
    return wt;
  };
  const readOf = (wt, users = [], prHead = () => null) => worktreeRead({ users: () => users, git: (a) => { try { return g(wt, ...a); } catch { return null; } }, fetched: () => true, prHead });
  // The pass's removal, run as pass.mjs runs it, in the main checkout.
  const remove = (a) => removeFinished(a, (args) => { try { return { ok: true, out: g(main, ...args) }; } catch (e) { return { ok: false, out: String(e.stderr || e.message) }; } });
  const hasBranch = (b) => { try { g(main, 'rev-parse', '--verify', '-q', `refs/heads/${b}`); return true; } catch { return false; } };
  const dirs = (...keys) => keys.map((name) => ({ name, path: join(wts, name), tracker: true }));
  const wsnap = (tickets, keys, more = {}) => snap(tickets, { modes: modes('off', { [DROP_WORKTREE]: 'on' }), worktreeDirs: dirs(...keys), root: main, owned: new Set(), ownersUnread: false, ...more });
  const reads = (users) => ({ worktree: (a) => readOf(a.wt, users?.(a.wt) ?? []) });
  const worktreeReads = (r) => r.actions.filter((a) => a.type === 'worktree').map((a) => a.wt);
  const done = (key, more = {}) => ({ key, state: 'done', branch: `feat/${key}-x`, ...more });

  // AC1
  const wt1 = worktree('AB-1');
  const head1 = g(wt1, 'rev-parse', 'HEAD').trim();
  const r = run(wsnap(byKey(done('AB-1')), ['AB-1']), reads());
  t('DS-1116 AC1 a done ticket\'s clean, pushed worktree is removed', verbs(r), j([['AB-1', 'drop-worktree']]));
  t('DS-1116 AC1 the removal names the worktree, its branch and the head read', j([r.settles[0].wt, r.settles[0].branch, r.settles[0].head]), j([wt1, 'feat/AB-1-x', head1]));
  const undo1 = `git -C ${main} worktree add -b feat/AB-1-x ${wt1} ${head1}`;
  t('DS-1116 AC1 logged, with how to undo it', r.settles[0].did, `worktree ${wt1} and its branch feat/AB-1-x removed: AB-1 is done, and it holds nothing a remote lacks (undo: ${undo1})`);
  t('DS-1116 AC1 with a decision entry, which the digest lists under Taken for you', j([r.settles[0].option, r.settles[0].category]), j(['remove it', 'engineering']));
  t('DS-1116 AC1 removed by the pass, the worktree and its branch are gone', j([remove(r.settles[0]), existsSync(wt1), hasBranch('feat/AB-1-x')]), j([{ refused: null, branchLeft: null }, false, false]));
  execFileSync('sh', ['-c', undo1], { stdio: 'ignore' });
  t('DS-1116 AC1 and its undo brings it back at its head, on its branch', j([g(wt1, 'rev-parse', 'HEAD').trim(), g(wt1, 'rev-parse', '--abbrev-ref', 'HEAD').trim()]), j([head1, 'feat/AB-1-x']));

  const dropped = (answers = {}, more = {}) => run(wsnap({}, ['AB-1'], more), { ...reads(), ...answers });
  t('DS-1116 AC1 a dropped ticket\'s (in no batch, done in Jira) is removed', j(dropped({ tracker: 'done' }).settles.map((a) => [a.key, a.verb])), j([['AB-1', 'drop-worktree']]));
  t('DS-1116 one in no batch that Jira has not done is someone\'s work, and is not read', j([dropped({ tracker: 'indeterminate' }).actions.length, worktreeReads(dropped({ tracker: 'indeterminate' })).length]), j([2, 0]));
  t('DS-1116 nor one another batch holds', dropped({ tracker: 'done' }, { owned: new Set(['AB-1']) }).actions.length, 1);
  t('DS-1116 nor any while a batch could not be read', dropped({ tracker: 'done' }, { ownersUnread: true }).actions.length, 1);
  t('DS-1116 nor a folder not named for a tracker key', run(wsnap({}, [], { worktreeDirs: [{ name: 'scratch', path: join(wts, 'scratch'), tracker: false }] }), { tracker: 'done' }).actions.length, 1);
  t('DS-1116 a ticket still being worked is not read', worktreeReads(run(wsnap(byKey({ key: 'AB-1', state: 'parked' }), ['AB-1']), reads())).length, 0);
  t('DS-1116 nor one that records its worktree elsewhere', worktreeReads(run(wsnap(byKey(done('AB-1', { worktree: '/elsewhere/AB-1' })), ['AB-1']), reads())).length, 0);

  // AC2
  writeFileSync(join(wt1, 'notes.txt'), 'mine\n');
  writeFileSync(join(wt1, 'a.txt'), 'changed\n');
  const dirty = run(wsnap(byKey(done('AB-1')), ['AB-1']), reads());
  t('DS-1116 AC2 uncommitted changes keep it', dirty.settles.length, 0);
  t('DS-1116 AC2 one item, naming the files and the exact command', j(dirty.waits.map((w) => [w.key, w.cause, w.line])),
    j([['AB-1', 'step', `AB-1: its worktree ${wt1} is kept: it has uncommitted or untracked files: a.txt; notes.txt. To clear it, commit and push them, or discard them and remove it with \`git -C ${main} worktree remove --force ${wt1}\`; a pass removes it once it holds nothing a remote lacks`]]));
  t('DS-1116 AC2 and again next pass while it holds them', run({ ...wsnap(byKey(done('AB-1')), ['AB-1']), ledger: dirty.ledger }, reads()).waits.length, 1);
  const shadowDirty = run(wsnap(byKey(done('AB-1')), ['AB-1'], { modes: modes('off', { [DROP_WORKTREE]: 'shadow' }) }), reads());
  t('DS-1116 AC2 at shadow no item is raised; it is said once', j([shadowDirty.waits.length, shadowDirty.notes.length, run({ ...wsnap(byKey(done('AB-1')), ['AB-1'], { modes: modes('off', { [DROP_WORKTREE]: 'shadow' }) }), ledger: shadowDirty.ledger }, reads()).notes.length]), j([0, 1, 0]));
  g(wt1, 'checkout', '--', 'a.txt'); g(wt1, 'clean', '-fq');
  // A change staged, then its file put back as it was, is still held: the index has it.
  writeFileSync(join(wt1, 'a.txt'), 'staged\n'); g(wt1, 'add', 'a.txt'); writeFileSync(join(wt1, 'a.txt'), 'a\n');
  t('DS-1116 AC2 a staged change is held though the file reads as committed', j(readOf(wt1).dirty), j(['a.txt']));
  g(wt1, 'reset', '-q');

  // AC3
  writeFileSync(join(wt1, 'c.txt'), 'c\n');
  g(wt1, 'add', 'c.txt'); g(wt1, 'commit', '-q', '-m', 'local only');
  const sha = g(wt1, 'log', '-1', '--format=%h').trim();
  const ahead = run(wsnap(byKey(done('AB-1')), ['AB-1']), reads());
  t('DS-1116 AC3 commits on no remote branch keep it', ahead.settles.length, 0);
  t('DS-1116 AC3 and the item names the commits', j(ahead.waits.map((w) => w.line)),
    j([`AB-1: its worktree ${wt1} is kept: it has 1 commit(s) on no origin branch: ${sha} local only. To clear it, push them with \`git -C ${wt1} push origin feat/AB-1-x\`, or remove it and them with \`git -C ${main} worktree remove ${wt1} && git -C ${main} branch -D feat/AB-1-x\`; a pass removes it once it holds nothing a remote lacks`]));
  g(wt1, 'push', '-q', 'origin', 'feat/AB-1-x');
  t('DS-1116 AC3 pushed, it is removed', verbs(run(wsnap(byKey(done('AB-1')), ['AB-1']), reads())), j([['AB-1', 'drop-worktree']]));
  // A commit on another remote branch is not lost by removing it.
  g(wt1, 'checkout', '-q', '-b', 'other');
  t('DS-1116 AC3 a branch never pushed whose commits another remote branch has is removed', verbs(run(wsnap(byKey(done('AB-1')), ['AB-1']), reads())), j([['AB-1', 'drop-worktree']]));
  g(wt1, 'checkout', '-q', 'feat/AB-1-x');
  // Merged by squash or rebase, its branch deleted on origin: its commits are on no origin branch, but its
  // PR's head on origin is the worktree's head.
  g(wt1, 'push', '-q', 'origin', '--delete', 'feat/AB-1-x'); g(main, 'fetch', '-q', '--prune', 'origin');
  const head3 = g(wt1, 'rev-parse', 'HEAD').trim();
  const squashed = (prHead) => run(wsnap(byKey(done('AB-1', { result: { pr: 7 } })), ['AB-1']), { worktree: (a) => readOf(a.wt, [], () => (a.pr === 7 ? prHead : null)) });
  const merged = squashed(head3);
  t('DS-1116 AC3 merged by squash, its branch deleted: removed, as its PR\'s head holds its commits', verbs(merged), j([['AB-1', 'drop-worktree']]));
  t('DS-1116 AC3 and its undo fetches that head first', merged.settles[0]?.undo, `git -C ${main} fetch origin refs/pull/7/head && git -C ${main} worktree add -b feat/AB-1-x ${wt1} ${head3}`);
  const otherHead = squashed(g(main, 'rev-parse', 'HEAD').trim());
  t('DS-1116 AC3 but kept, with its item, where its PR\'s head is another commit', j([otherHead.settles.length, otherHead.waits.length]), j([0, 1]));
  g(wt1, 'push', '-q', 'origin', 'feat/AB-1-x'); g(main, 'fetch', '-q', 'origin');

  // A branch that moved after it was read is left, though its worktree goes.
  const wt2 = worktree('AB-2');
  const moved = remove({ wt: wt2, branch: 'feat/AB-2-x', head: g(main, 'rev-parse', 'HEAD').trim() });
  t('DS-1116 a branch no longer at the head read is not deleted', j([moved.refused, !!moved.branchLeft, existsSync(wt2), hasBranch('feat/AB-2-x')]), j([null, true, false, true]));

  // AC4, a real process working in it
  const live = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: wt1, stdio: 'ignore' });
  try {
    // The process table is read once, after the child started in the worktree (suite-wait.mjs caches it).
    const users = () => dirUsers(wt1, [process.pid])?.map((u) => usersText([u])) ?? null;
    const busy = run(wsnap(byKey(done('AB-1')), ['AB-1']), { worktree: (a) => worktreeRead({ users, git: (x) => { try { return g(a.wt, ...x); } catch { return null; } }, fetched: () => true }) });
    t('DS-1116 AC4 a worktree a live process works in is kept', j([busy.settles.length, busy.waits.length]), j([0, 0]));
    t('DS-1116 AC4 and said once, naming the process', /^worktree \S+ kept: it is the working folder of pid \d+/.test(busy.notes[0]?.line ?? '') && busy.notes[0].line.includes(`pid ${live.pid}`), true);
  } finally { live.kill('SIGKILL'); }
  t('DS-1116 AC4 git is not read while a process works in it', j(worktreeRead({ users: () => ['pid 1 (x)'], git: () => { throw new Error('read'); }, fetched: () => true })),
    j({ users: ['pid 1 (x)'], dirty: null, unpushed: null, branch: null, head: null, onPr: false }));

  // The other preconditions
  const unmetWt = (name, tickets, answers, why) => {
    const x = run(wsnap(tickets, ['AB-1']), { ...reads(), ...answers });
    t(`DS-1116 ${name}: kept and said once`, j([x.settles.length, x.waits.length, x.notes.map((n) => n.line)]), j([0, 0, [`worktree ${wt1} kept: ${why}`]]));
  };
  unmetWt('a fix try still to run', byKey(done('AB-1', { fix: { kind: 'review', pr: 3 } })), {}, 'a fix try on AB-1 is still to run');
  unmetWt('processes unreadable', byKey(done('AB-1')), { worktree: { users: null } }, `which processes work in ${wt1} could not be read`);
  unmetWt('git unreadable', byKey(done('AB-1')), { worktree: (a) => readOf(join(a.wt, 'nope')) }, `git could not read ${wt1}`);
  unmetWt('remotes not fetched', byKey(done('AB-1')), { worktree: (a) => worktreeRead({ users: () => [], git: (x) => g(a.wt, ...x), fetched: () => false }) }, `git could not read ${wt1}`);
  t('DS-1116 off: no worktree is read', run(wsnap(byKey(done('AB-1')), ['AB-1'], { modes: modes('off') }), reads()).actions.length, 1);
  const sh = run(wsnap(byKey(done('AB-1')), ['AB-1'], { modes: modes('off', { [DROP_WORKTREE]: 'shadow' }) }), reads());
  t('DS-1116 shadow: one would-do line and nothing done', j([sh.settles.length, sh.settles[0].shadow, sh.settles[0].would.startsWith(`would remove its worktree ${wt1} and its branch feat/AB-1-x: AB-1 is done`)]), j([1, true, true]));
  t('DS-1116 shadow: said once', run({ ...wsnap(byKey(done('AB-1')), ['AB-1'], { modes: modes('off', { [DROP_WORKTREE]: 'shadow' }) }), ledger: sh.ledger }, reads()).settles.length, 0);
  t('DS-1116 the decider is given no worktree removal', [...deciderSettings({ bin: '/b', state: '/s' }).permissions.allow, ...deciderSettings({ bin: '/b', state: '/s', judgement: 'yes' }).permissions.allow].filter((a) => /worktree|drop-worktree/.test(a)).join(), '');
  const quietWt = withNoIo(() => run(wsnap(byKey(done('AB-1')), ['AB-1']), { worktree: { users: [], dirty: [], unpushed: [], branch: 'feat/AB-1-x', head: 'abc' } }).settles.length);
  t('DS-1116 the decision does no IO', j([quietWt.out, quietWt.threw, quietWt.calls]), j([1, null, []]));
}

// ---- mirror "Blocked by" lines as Blocks links ----
{
  // A stubbed tracker: key -> { description, blockedBy }; a key it lacks does not exist, one set to null is unread.
  const jira = (issues) => (a) => {
    if (!Object.hasOwn(issues, a.key)) return { exists: false };
    const i = issues[a.key];
    return i && { exists: true, description: i.description ?? '', blockedBy: i.blockedBy ?? [] };
  };
  const mirrorSnap = (tickets, more = {}) => snap(tickets, { modes: modes('off', { [LINK_MIRROR]: 'on' }), trackerKeys: new Set(Object.keys(tickets)), linkGrant: 'yes', ...more });
  const queued = (key, more = {}) => ({ key, state: 'queued', ...more });
  const mirror = (issues, tickets = byKey(queued('AB-1')), more = {}, answers = {}) => run(mirrorSnap(tickets, more), { issue: jira(issues), ...answers });
  const links = (r) => j(r.settles.map((a) => [a.key, a.verb, a.other]));
  const lines = (r) => r.notes.map((n) => n.line);

  t('a line reads only in its one form', j(blockedByLines('Blocked by AB-2\n* blocked by ab-3\n- BLOCKED BY AB-4  \nBlocked by AB-5, AB-6\nBlocked by: AB-7\nThis is blocked by AB-8\n*Blocked by AB-9*\nBlocked by AB\\-10')),
    j(['AB-2', 'AB-3', 'AB-4', 'AB-10']));
  t('a key named twice reads once', j(blockedByLines('Blocked by AB-2\nBlocked by AB-2')), j(['AB-2']));
  const blocks = { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' };
  t('issueOf reads blocked-by as the rest of desk does: inward "is blocked by" links only', j(issueOf({ fields: { description: 'x', issuelinks: [
    { type: blocks, inwardIssue: { key: 'AB-2' } }, { type: blocks, outwardIssue: { key: 'AB-3' } }, { type: { name: 'Relates', inward: 'relates to' }, inwardIssue: { key: 'AB-4' } },
    { type: { name: 'Blocks', inward: 'depends on' }, inwardIssue: { key: 'AB-5' } }] } }).blockedBy), j(['AB-2']));

  // AC1
  const base = { 'AB-1': { description: 'Does a thing.\nBlocked by AB-2' }, 'AB-2': {} };
  const r = mirror(base);
  t('AC1 a line with no link gets one', links(r), j([['AB-1', 'link', 'AB-2']]));
  t('AC1 logged as mirrored, with how to undo it', r.settles[0].did, 'linked as blocked by AB-2, mirrored from its "Blocked by AB-2" line (undo: desk-jira unlink AB-1 AB-2 Blocks)');
  t('AC1 recorded as desk\'s', j(Object.values(r.ledger.mirrored)), j([{ at: at(), key: 'AB-1', other: 'AB-2' }]));
  t('AC1 a tracker call, for the digest', j([r.settles[0].category, r.settles[0].option]), j(['tracker', 'link it']));
  t('a ticket is not read again inside MIRROR_EVERY_MS', mirror(base, undefined, { ledger: r.ledger }).actions.filter((a) => a.type === 'issue').length, 0);
  t('nor is a done ticket, or one not on the tracker', mirror(base, byKey(queued('AB-1', { state: 'done' }))).actions.filter((a) => a.type === 'issue').length
    + mirror(base, undefined, { trackerKeys: new Set() }).actions.filter((a) => a.type === 'issue').length, 0);
  const later = { passAt: at(MIRROR_EVERY_MS), ledger: r.ledger };
  t('AC1 once linked, nothing more is done', links(mirror({ ...base, 'AB-1': { ...base['AB-1'], blockedBy: ['AB-2'] } }, undefined, later)), '[]');

  // AC2
  const gone = mirror({ 'AB-1': { description: 'Does a thing.', blockedBy: ['AB-2'] }, 'AB-2': {} }, undefined, later);
  t('AC2 a mirrored link whose line has gone is removed', links(gone), j([['AB-1', 'unlink', 'AB-2']]));
  t('AC2 logged with how to undo it', gone.settles[0].did, 'mirrored link to AB-2 removed, its "Blocked by AB-2" line gone (undo: desk-jira link AB-1 blocked-by AB-2)');
  t('AC2 and no longer recorded as desk\'s', Object.keys(gone.ledger.mirrored).length, 0);
  const unlinked = mirror({ 'AB-1': { description: 'Blocked by AB-2' }, 'AB-2': {} }, undefined, later);
  t('a mirrored link a person removed while its line stands is not made again', links(unlinked), '[]');
  t('and that is said once', j(lines(unlinked).map((l) => l.replace(/ at \S+ /, ' at <t> '))), j(['"Blocked by AB-2" not linked again: desk linked it at <t> and it has been removed since, so it stays a person\'s: remove the line, or link it by hand']));
  // The person then links it by hand, as the note says, and later removes the line: their link stays.
  const relinked = mirror({ 'AB-1': { description: 'Blocked by AB-2', blockedBy: ['AB-2'] }, 'AB-2': {} }, undefined, { passAt: at(2 * MIRROR_EVERY_MS), ledger: unlinked.ledger });
  t('AC3 a link a person made again after removing desk\'s is no longer recorded as desk\'s', Object.keys(relinked.ledger.mirrored).length, 0);
  t('AC3 so its line going later leaves the person\'s link', links(mirror({ 'AB-1': { description: '', blockedBy: ['AB-2'] }, 'AB-2': {} }, undefined, { passAt: at(3 * MIRROR_EVERY_MS), ledger: relinked.ledger })), '[]');
  t('AC3 nor is it removed when the line goes before desk reads the link again', links(mirror({ 'AB-1': { description: '', blockedBy: ['AB-2'] }, 'AB-2': {} }, undefined, { passAt: at(2 * MIRROR_EVERY_MS), ledger: unlinked.ledger })), '[]');
  const bothGone = mirror({ 'AB-1': { description: '' }, 'AB-2': {} }, undefined, later);
  t('a mirrored link and its line both gone is forgotten', j([links(bothGone), Object.keys(bothGone.ledger.mirrored).length]), j(['[]', 0]));

  // AC3
  const person = mirror({ 'AB-1': { description: 'Nothing written.', blockedBy: ['AB-2'] }, 'AB-2': {} });
  t('AC3 a Blocks link a person added, with no line, is left alone', j([links(person), lines(person)]), j(['[]', []]));
  const both = mirror({ 'AB-1': { description: 'Blocked by AB-2', blockedBy: ['AB-2'] }, 'AB-2': {} });
  t('AC3 a person\'s link that a line also names is not recorded as desk\'s', j([links(both), Object.keys(both.ledger.mirrored)]), j(['[]', []]));
  t('AC3 so its line going later leaves it', links(mirror({ 'AB-1': { description: '', blockedBy: ['AB-2'] }, 'AB-2': {} }, undefined, { passAt: at(MIRROR_EVERY_MS), ledger: both.ledger })), '[]');

  // AC4
  const missing = mirror({ 'AB-1': { description: 'Blocked by AB-404' } });
  t('AC4 a key that does not exist is not linked', links(missing), '[]');
  t('AC4 and the line is logged', j(lines(missing)), j(['"Blocked by AB-404" not linked: AB-404 does not exist']));
  t('AC4 logged once', lines(mirror({ 'AB-1': { description: 'Blocked by AB-404' } }, undefined, { passAt: at(MIRROR_EVERY_MS), ledger: missing.ledger })).length, 0);
  const other = mirror({ 'AB-1': { description: 'Blocked by XY-2' }, 'XY-2': {} });
  t('AC4 a key in another project is not linked, nor read', j([links(other), other.actions.filter((a) => a.type === 'issue').map((a) => a.key)]), j(['[]', ['AB-1']]));
  t('AC4 and the line is logged', j(lines(other)), j(['"Blocked by XY-2" not linked: XY-2 is in another project than AB-1']));
  t('a key that could not be read is not linked', j(lines(mirror({ 'AB-1': { description: 'Blocked by AB-2' }, 'AB-2': null }))), j(['"Blocked by AB-2" not linked: AB-2 could not be read']));

  // AC5
  const loop = { 'AB-1': { description: 'Blocked by AB-2' }, 'AB-2': { blockedBy: ['AB-3'] }, 'AB-3': { blockedBy: ['AB-1'] } };
  const cyc = mirror(loop);
  t('AC5 a link that would close a cycle is not made', links(cyc), '[]');
  t('AC5 one item names the cycle', j(cyc.waits.map((w) => [w.key, w.cause, w.line])),
    j([['AB-1', 'step', 'AB-1: its "Blocked by AB-2" line is not linked, as that would make a cycle: AB-1 is blocked by AB-2 is blocked by AB-3 is blocked by AB-1: remove the line, or one of the links in the cycle']]));
  t('AC5 the item stands on passes that do not read the ticket again', mirror(loop, undefined, { ledger: cyc.ledger }).waits.length, 1);
  t('AC5 and goes once the cycle is gone', mirror({ ...loop, 'AB-3': {} }, undefined, { passAt: at(MIRROR_EVERY_MS), ledger: cyc.ledger }).waits.length, 0);
  const pair = mirror({ 'AB-1': { description: 'Blocked by AB-2' }, 'AB-2': { description: 'Blocked by AB-1' } }, byKey(queued('AB-1'), queued('AB-2')));
  t('AC5 two lines naming each other: the first is linked, the second is the cycle', j([links(pair), pair.waits.map((w) => w.key)]), j([j([['AB-1', 'link', 'AB-2']]), ['AB-2']]));
  t('AC5 a ticket naming itself is a cycle', j(mirror({ 'AB-1': { description: 'Blocked by AB-1' } }).waits.map((w) => w.line.split(': ')[2])), j(['AB-1 is blocked by AB-1']));
  // A readable chain with no cycle, longer than the walk may read: it ends on an issue blocked by nothing.
  const chain = Object.fromEntries([['AB-1', { description: 'Blocked by AB-2' }],
    ...Array.from({ length: MIRROR_WALK_MAX + 2 }, (_, i) => [`AB-${i + 2}`, { blockedBy: [`AB-${i + 3}`] }]), [`AB-${MIRROR_WALK_MAX + 4}`, {}]]);
  const long = mirror(chain);
  t('a cycle check stops at MIRROR_WALK_MAX reads, and does not link', j([long.actions.filter((a) => a.type === 'issue').length, links(long), lines(long)[0]]),
    j([MIRROR_WALK_MAX + 1, '[]', '"Blocked by AB-2" not linked: whether linking AB-2 makes a cycle could not be read']));
  const shadowCycle = mirror(loop, undefined, { modes: modes('off', { [LINK_MIRROR]: 'shadow' }) });
  t('shadow: a cycle is logged, and no item raised', j([shadowCycle.waits.length, lines(shadowCycle).length]), j([0, 1]));

  // the rows
  const shadow = mirror(base, undefined, { modes: modes('off', { [LINK_MIRROR]: 'shadow' }), linkGrant: 'no' });
  t('shadow: one would-do line and nothing done or recorded', j([shadow.settles.length, shadow.settles[0].shadow, shadow.settles[0].would, Object.keys(shadow.ledger.mirrored).length]),
    j([1, true, 'would link it as blocked by AB-2, mirrored from its "Blocked by AB-2" line (undo: desk-jira unlink AB-1 AB-2 Blocks)', 0]));
  t('off: no issue is read', mirror(base, undefined, { modes: modes('off') }).actions.length, 1);
  const ask = mirror(base, undefined, { linkGrant: 'ask' });
  t('jira-edit ask: nothing linked, one item with the command', j([ask.settles.length, ask.waits.map((w) => [w.cause, w.line])]),
    j([0, [['grant', 'AB-1: its "Blocked by AB-2" line has no Blocks link: run `desk-jira link AB-1 blocked-by AB-2`, or set config §3 jira-edit to yes for desk to keep such links']]]));
  const askAgain = mirror(base, undefined, { linkGrant: 'ask', ledger: ask.ledger });
  t('jira-edit ask: the item stands on passes that do not read the ticket again', j([askAgain.actions.filter((a) => a.type === 'issue').length, askAgain.waits.length]), j([0, 1]));
  t('jira-edit ask: and goes once the link is there', mirror({ ...base, 'AB-1': { ...base['AB-1'], blockedBy: ['AB-2'] } }, undefined, { linkGrant: 'ask', passAt: at(MIRROR_EVERY_MS), ledger: ask.ledger }).waits.length, 0);
  t('jira-edit no: nothing linked or raised, logged once', j([mirror(base, undefined, { linkGrant: 'no' }).settles.length, lines(mirror(base, undefined, { linkGrant: 'no' }))]),
    j([0, ['its "Blocked by AB-2" line has no Blocks link, but config §3 jira-edit is no: `desk-jira link AB-1 blocked-by AB-2`']]));
  const refused = mirror(base, undefined, {}, { settle: false });
  t('a refused link is not recorded as desk\'s', Object.keys(refused.ledger.mirrored).length, 0);
  t('what it made is forgotten once its ticket leaves the queue', Object.keys(mirror(base, byKey(queued('AB-9')), { ledger: r.ledger }).ledger.mirrored).length, 0);
}

// ---- DS-1197 rebuild a conflicting sweep by its recorded command ----
{
  const MARK = '<!-- desk-pr:sweep v=1 command="pnpm sort-imports" check="apps/api: pnpm test \\"a b\\"" -->';
  t('DS-1197 the marker reads its command and check', j(sweepMarker(`## Summary\n\n${MARK}\n\nmore`)), j({ command: 'pnpm sort-imports', check: 'apps/api: pnpm test "a b"' }));
  t('DS-1197 a body with no marker records none', sweepMarker('## Summary\nnothing'), null);
  t('DS-1197 nor does an unread body', sweepMarker(null), null);
  t('DS-1197 a marker inside other text is not one', sweepMarker(`see ${MARK}`), null);
  t('DS-1197 an empty command is none', sweepMarker('<!-- desk-pr:sweep v=1 command="" check="x" -->'), null);
  t('DS-1197 a command with no check is none', sweepMarker('<!-- desk-pr:sweep v=1 command="x" -->'), null);
  t('DS-1197 a command holding a newline is none', sweepMarker('<!-- desk-pr:sweep v=1 command="a\\nb" check="x" -->'), null);
  t('DS-1197 another version is none', sweepMarker('<!-- desk-pr:sweep v=2 command="a" check="x" -->'), null);

  const HEAD = 'a'.repeat(40);
  const st = (ticket = {}, pr = {}, more = {}) => ({ ticket: { key: 'AB-1', sweep: true, worktree: '/wt/AB-1', state: 'pr', ...ticket },
    pr: { number: 10, head: HEAD, branch: 'chore/AB-1-sort', body: MARK, ...pr }, base: 'main', conflict: true, ...more });
  const why = (s) => { const p = sweepRedo.preconditions(s); return p.ok ? 'ok' : p.why; };
  t('DS-1197 a sweep PR in conflict recording its command may be rebuilt', why(st()), 'ok');
  t('DS-1197 a ticket that is no sweep is not', why(st({ sweep: false })), 'AB-1 is not a sweep');
  t('DS-1197 a PR not in conflict is not', why(st({}, {}, { conflict: false })), 'PR #10 does not conflict with main');
  t('DS-1197 AC4 a PR recording no command is not', why(st({}, { body: 'plain' })), 'PR #10 records no sweep command and check');
  t('DS-1197 a PR whose head is unread is not', why(st({}, { head: null })), "PR #10's head could not be read");
  t('DS-1197 a ticket with a worker running is not', why(st({ state: 'running' })), 'a worker is running on AB-1');
  t('DS-1197 a ticket with no worktree is not', why(st({ worktree: null })), 'AB-1 has no worktree to rebuild it in');
  t('DS-1197 a head already rebuilt is not again', why(st({ sweep_redo: { head: HEAD, outcome: 'refused' } })), 'PR #10 was rebuilt at aaaaaaaaa already (refused)');
  t('DS-1197 a new head is', why(st({ sweep_redo: { head: 'b'.repeat(40), outcome: 'refused' } })), 'ok');
  t('DS-1197 the act names the worktree, head and both commands', j(sweepRedo.act(st())),
    j({ verb: 'sweep-redo', pr: 10, branch: 'chore/AB-1-sort', head: HEAD, worktree: '/wt/AB-1', command: 'pnpm sort-imports', check: 'apps/api: pnpm test "a b"' }));
  t('DS-1197 its undo puts the head back, leased on the pushed one', sweepRedo.undo({ ...st(), pushed: 'c'.repeat(40) }),
    `git push --force-with-lease=chore/AB-1-sort:${'c'.repeat(40)} origin ${HEAD}:refs/heads/chore/AB-1-sort`);
  t('DS-1197 its row is a settle row, unset off', settleModes(() => null)[SWEEP_REDO], 'off');
  t('DS-1197 reconcile runs no sweep rebuild', verbs(run(snap(byKey({ key: 'AB-1', sweep: true, state: 'pr', worktree: '/wt' }), { modes: modes('off', { [SWEEP_REDO]: 'on' }) }))), '[]');
}

// ---- adopt the containing PR ----
{
  // Git ancestry fixtures: c1 <- c2 on one line, c1 <- c3 beside it, and c4 on c2 only in origin, under a PR ref.
  const root = scratch('settle-adopt-');
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const g = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env, encoding: 'utf8' }).trim();
  const origin = join(root, 'origin'), clone = join(root, 'clone');
  g(root, 'init', '-q', origin);
  const commit = (name, parent) => {
    if (parent) g(origin, 'checkout', '-q', '--detach', parent);
    writeFileSync(join(origin, 'f'), name);
    g(origin, 'add', 'f');
    g(origin, 'commit', '-q', '-m', name);
    return g(origin, 'rev-parse', 'HEAD');
  };
  const c1 = commit('c1'), c2 = commit('c2'), c3 = commit('c3', c1);
  g(origin, 'branch', 'main', c2);
  g(root, 'clone', '-q', '--branch', 'main', origin, clone);
  g(origin, 'branch', 'side', c3);
  const c4 = commit('c4', c2);
  g(origin, 'update-ref', 'refs/pull/7/head', c4);
  const git = (args) => { const r = spawnSync('git', ['-C', clone, ...args], { env, encoding: 'utf8' }); return { ok: r.status === 0, code: r.status, out: `${r.stdout}${r.stderr}`.trim() }; };
  t('a head holds an ancestor of it', headContains(git, { head: c2, pr: 1, of: c1, ofPr: 2 }), true);
  t('a head does not hold its descendant', headContains(git, { head: c1, pr: 1, of: c2, ofPr: 2 }), false);
  t('a head holds itself', headContains(git, { head: c2, pr: 1, of: c2, ofPr: 2 }), true);
  t('a head the clone lacks is fetched from its PR ref', headContains(git, { head: c4, pr: 7, of: c1, ofPr: 2 }), true);
  t('two heads beside each other: neither holds the other', [headContains(git, { head: c3, pr: 8, of: c2, ofPr: 1 }), headContains(git, { head: c2, pr: 1, of: c3, ofPr: 8 })].join(), 'false,false');
  t('a head no PR ref gives is unread', headContains(git, { head: 'f'.repeat(40), pr: 9, of: c1, ofPr: 2 }), null);
  t('a head that is no SHA is unread, with no git call', headContains(() => { throw new Error('called'); }, { head: null, pr: 9, of: c1, ofPr: 2 }), null);

  const H10 = 'a'.repeat(40), H11 = 'b'.repeat(40);
  const two = (more10 = {}, more11 = {}) => [pr(10, { headRefOid: H10, ...more10 }), pr(11, { headRefName: 'feat/AB-1-more', headRefOid: H11, ...more11 })];
  const tk = (more = {}) => ({ key: 'AB-1', state: 'done', branch: 'feat/AB-1-thing', result: { pr: '10' }, worktree: null, ...more });
  const adoptOn = (more = {}) => snap(byKey(tk()), { prs: two(), modes: modes('off', { [ADOPT_PR]: 'on' }), ...more });
  // PR 11's head holds PR 10's; not the other way.
  const elevenHolds = (a) => a.pr === 11;
  {
    const s = adoptOn();
    const r = run(s, { contains: elevenHolds });
    t('AC1 the containing PR is adopted and the other closed', j(r.settles.map((a) => [a.key, a.verb, a.adopt, a.pr, a.close])), j([['AB-1', 'adopt', 11, 10, true]]));
    t('AC1 adopting records it as the ticket\'s PR, on its branch', j(r.settles[0].fields), j(['result.pr=11', 'branch=feat/AB-1-more']));
    t('AC1 ancestry is read both ways', j(r.contains.map((a) => [a.pr, a.ofPr])), j([[10, 11], [11, 10]]));
    t('AC1 the close comment names the adopted PR and how to reopen', r.settles[0].comment.startsWith('desk is closing this PR unmerged: PR #11 for AB-1 holds every commit of its head (aaaaaaaaa), and is AB-1\'s PR now.')
      && r.settles[0].comment.includes('`gh pr reopen 10 --repo o/r, then queue.mjs set AB-1 result.pr=10 branch=feat/AB-1-thing`'), true);
    t('AC1 logged with how to undo it', r.settles[0].did, 'PR #11 adopted, PR #10 closed unmerged: PR #11 holds every commit of PR #10 (undo: gh pr reopen 10 --repo o/r, then queue.mjs set AB-1 result.pr=10 branch=feat/AB-1-thing)');
    t('AC1 with a decision entry', j([r.settles[0].option, r.settles[0].category]), j(['adopt #11 and close #10', 'engineering']));
    t('AC1 the other way round, the recorded PR is kept and only the other closed', j(run(s, { contains: (a) => a.pr === 10 }).settles.map((a) => [a.adopt, a.pr, a.fields])), j([[10, 11, []]]));
    t('AC1 a draft_pr naming the closed PR is cleared', j(run({ ...s, tickets: byKey(tk({ draft_pr: 10 })) }, { contains: elevenHolds }).settles[0].fields), j(['result.pr=11', 'branch=feat/AB-1-more', 'draft_pr=null']));
    t('AC1 the same head both sides: the recorded PR is kept', j(run(s, { contains: true }).settles.map((a) => [a.adopt, a.pr])), j([[10, 11]]));
    t('AC1 the same head, the one on its branch where neither is recorded', j(run({ ...s, tickets: byKey(tk({ result: null, branch: 'feat/AB-1-more' })) }, { contains: true }).settles.map((a) => [a.adopt, a.pr])), j([[11, 10]]));
    const again = run({ ...s, ledger: r.ledger, passAt: at(60000) }, { contains: elevenHolds });
    t('AC1 settled once at these heads: not again (a person reopened it)', again.settles.length + again.waits.length, 0);
    t('AC1 a new head is another state', run({ ...s, prs: two({}, { headRefOid: 'c'.repeat(40) }), ledger: r.ledger }, { contains: elevenHolds }).settles.length, 1);

    // AC2
    const apart = run(s, { contains: false });
    t('AC2 neither holding the other: nothing closed or adopted', apart.settles.length, 0);
    t('AC2 one item names both', j(apart.waits.map((w) => [w.key, w.cause])), j([['AB-1', 'step']]));
    t('AC2 naming both PRs and their branches', apart.waits[0].line.startsWith('AB-1: PRs #10 (feat/AB-1-thing) and #11 (feat/AB-1-more) are both open for it, and neither holds the other\'s commits'), true);
    t('AC2 and again next pass while both stay open', run({ ...s, ledger: apart.ledger }, { contains: false }).waits.length, 1);
    t('AC2 at shadow: said once, no item', j([run({ ...s, modes: modes('off', { [ADOPT_PR]: 'shadow' }) }, { contains: false }).waits.length,
      run({ ...s, modes: modes('off', { [ADOPT_PR]: 'shadow' }) }, { contains: false }).notes.map((n) => n.line)]), j([0, ['PRs #10 and #11 left as they are: neither PR #10 nor PR #11 holds the other\'s commits']]));

    // AC3
    const other = run({ ...s, prs: two({}, { author: { login: 'someone' } }) }, { contains: elevenHolds });
    t('AC3 a PR by another author: nothing changed, nothing raised', other.settles.length + other.waits.length, 0);
    t('AC3 and neither head is read', other.contains.length, 0);
    t('AC3 the reason is logged once', j(other.notes.map((n) => n.line)), j(['PRs #10 and #11 left as they are: PR #11 was opened by someone, not by desk\'s account']));
    t('AC3 nor a PR without desk\'s fence', run({ ...s, prs: two({ body: 'a person wrote this' }) }, { contains: elevenHolds }).settles.length, 0);

    // §3 pr-close-superseded
    const ask = run({ ...s, closeGrant: 'ask' }, { contains: elevenHolds });
    t('at ask the PR is adopted and the close is the person\'s', j(ask.settles.map((a) => [a.adopt, a.close, a.fields])), j([[11, false, ['result.pr=11', 'branch=feat/AB-1-more']]]));
    t('at ask one item names the close', j(ask.waits.map((w) => [w.cause, w.line.includes('gh pr close 10 --repo o/r')])), j([['grant', true]]));
    const adopted = byKey(tk({ result: { pr: '11' }, branch: 'feat/AB-1-more' }));
    const next = run({ ...s, tickets: adopted, closeGrant: 'ask', ledger: ask.ledger }, { contains: elevenHolds });
    t('at ask, next pass: nothing adopted again, the item again', j([next.settles.length, next.waits.length]), j([0, 1]));
    t('once granted, the close is made', j(run({ ...s, tickets: adopted, ledger: ask.ledger }, { contains: elevenHolds }).settles.map((a) => [a.pr, a.close, a.fields])), j([[10, true, []]]));
    const setBack = run({ ...s, closeGrant: 'ask', ledger: ask.ledger }, { contains: elevenHolds });
    t('set back by a person after the adoption: not adopted again, nor its close asked', setBack.settles.length + setBack.waits.length, 0);
    t('set back: said once', j(setBack.notes.map((n) => n.line)), j(['PRs #10 and #11 left as they are: PR #11 was adopted at these heads, and AB-1 has been set back since']));
    t('set back, then granted: the PR the person chose is not closed', run({ ...s, ledger: ask.ledger }, { contains: elevenHolds }).settles.length, 0);
    const no = run({ ...s, closeGrant: 'no' }, { contains: elevenHolds });
    t('at no it is adopted, and the close not made is logged once', j([no.settles[0].close, no.waits.length, no.notes.map((n) => n.line)]),
      j([false, 0, ['PR #10 not closed: PR #11 holds every commit of PR #10, but config §3 pr-close-superseded is no']]));

    // the other preconditions
    const unmet = (name, more, answers, why) => {
      const x = run({ ...s, ...more }, answers);
      t(`${name}: left`, x.settles.length + x.waits.length, 0);
      t(`${name}: logged`, j(x.notes.map((n) => n.line)), j([`PRs #10 and #11 left as they are: ${why}`]));
    };
    unmet('ancestry unread', {}, { contains: null }, 'whether PR #10 or PR #11 holds the other\'s head could not be read');
    unmet('a worker running', { tickets: byKey(tk({ state: 'running' })) }, { contains: elevenHolds }, 'a worker is running on AB-1');
    unmet('a fix try pending on either', { tickets: byKey(tk({ fix: { kind: 'review', pr: 11 } })) }, { contains: elevenHolds }, 'a fix try on PR #11 is still to run');
    unmet('into another base', { prs: two({ baseRefName: 'release' }) }, { contains: elevenHolds }, 'PR #10 is into release, not main');
    unmet('its worktree on the other branch', { tickets: byKey(tk({ worktree: '/w/AB-1' })) }, { contains: elevenHolds }, 'its worktree holds feat/AB-1-thing, not PR #11\'s feat/AB-1-more, so a fix try there would miss it');
    t('with a worktree on the kept PR\'s branch, it is closed', run({ ...s, tickets: byKey(tk({ worktree: '/w/AB-1' })) }, { contains: (a) => a.pr === 10 }).settles.length, 1);
    const three = run({ ...s, prs: [...two(), pr(12, { headRefName: 'fix/AB-1-third' })] }, { contains: elevenHolds });
    t('three open PRs for one ticket: left, said once', j([three.settles.length, three.contains.length, three.notes.map((n) => n.line)]), j([0, 0, ['PRs #10, #11, #12 are all open for it, so none is adopted or closed']]));
    t('one open PR: nothing read', run({ ...s, prs: two().slice(0, 1) }).contains.length, 0);

    const shadow = run({ ...s, modes: modes('off', { [ADOPT_PR]: 'shadow' }), closeGrant: 'ask' }, { contains: elevenHolds });
    t('shadow: one would-do line, whatever §3 says', j([shadow.settles.length, shadow.settles[0].shadow, shadow.settles[0].would.startsWith('would adopt PR #11 and close PR #10 unmerged'), shadow.waits.length]), j([1, true, true, 0]));
    t('off: no ancestry is read', run({ ...s, modes: modes('off') }, { contains: elevenHolds }).contains.length, 0);
    const both = run({ ...s, modes: modes('off', { [ADOPT_PR]: 'on', [CLOSE_SUPERSEDED]: 'on' }), tickets: byKey(tk({ done_by: { pr: 20 } })) }, { contains: elevenHolds });
    t('a PR the superseded close shut this pass is not settled again', j(both.settles.map((a) => [a.rule, a.pr])), j([[CLOSE_SUPERSEDED, 10], [CLOSE_SUPERSEDED, 11]]));
  }
}

// ---- a ticket done by another's PR stays out of the archive while a PR of its own is open ----
{
  const by = (more = {}) => ({ key: 'AB-1', state: 'done', branch: 'feat/work', result: { pr: null }, draft_pr: null, merged_at: at(-1000), done_by: { pr: 20 }, ...more });
  const open = (more) => ({ number: 10, title: 'fix: change 10', headRefName: 'feat/other', ...more });
  let reads = 0;
  const kept = (ticket, prs) => { reads = 0; return keepDoneBy({ tickets: byKey(ticket) }, (pick) => { reads++; if (!prs) throw new Error('unread'); return pick({ prs }); }, 'o/r')(ticket, ticket.key); };
  t('DS-1951 kept while a PR on its branch is open', kept(by(), [open({ headRefName: 'feat/work' })]), true);
  t('DS-1951 kept while a PR naming its key in the title is open', kept(by(), [open({ title: 'fix(AB-1): x' })]), true);
  t('DS-1951 kept while the PR its status still names is open', kept(by({ pr_status: { pr: 10 } }), [open()]), true);
  t('DS-1951 kept where the open PRs could not be read', kept(by(), null), true);
  t('DS-1951 archived with none of its own open', kept(by(), [open()]), false);
  t('DS-1951 one not checked before the flush is kept', keepDoneBy({ tickets: {} }, () => [], 'o/r')(by(), 'AB-1'), true);
  t('DS-1951 a ticket with a merged PR of its own is not kept, and no PR is read for it', j([kept(by({ result: { pr: 7 }, done_by: null }), null), reads]), j([false, 0]));
  t('DS-1951 no PR is read for one the archive would not take', j([kept(by({ tracker_done: 'due' }), []), reads]), j([true, 0]));
}

// ---- AC7 the decider is given no settle verb ----
{
  const allow = [...deciderSettings({ bin: '/b', state: '/s' }).permissions.allow, ...deciderSettings({ bin: '/b', state: '/s', judgement: 'yes' }).permissions.allow];
  t('AC7 no allowed command runs settle.mjs', allow.filter((a) => /settle/.test(a)).join(), '');
  t('AC7 nor closes a PR or releases a hold', allow.filter((a) => /gh pr close|gh pr reopen| set:|release|hold/.test(a)).join(), '');
}

const quiet = withNoIo(() => run(snap(byKey(doneBy()), { prs: [pr(10)] })).settles.length);
t('the decision does no IO', j([quiet.out, quiet.threw, quiet.calls]), j([1, null, []]));

process.exit(fails ? 1 : 0);
