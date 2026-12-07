// suite: pass phase: settle verbs (release a hold whose blockers landed, close a superseded desk PR), run by reconcile
// layer: L1
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideReconcile, ruleModes } from '../desk/bin/pass/reconcile.mjs';
import { settleModes, releaseLanded, closeSuperseded, dropWorktree, worktreeRead, removeFinished, supersedingPr, SETTLE_ROWS, RELEASE_LANDED, CLOSE_SUPERSEDED, DROP_WORKTREE } from '../desk/bin/pass/settle.mjs';
import { dirUsers, usersText } from '../desk/bin/suite-wait.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  'pr-state': { state: 'MERGED', mergedAt: at(-1000) }, worktree: null, settle: true, note: undefined, wait: undefined, failed: undefined, ledger: undefined };
function run(s, answers = {}) {
  const handlers = Object.fromEntries(Object.keys(READS).map((type) => [type, (a) => {
    const v = Object.hasOwn(answers, type) ? answers[type] : READS[type];
    return typeof v === 'function' ? v(a) : v;
  }]));
  const actions = runSteps({ name: 'reconcile', snapshot: () => s, decide: decideReconcile, handlers, report: { failed: [] } });
  return { actions, settles: actions.filter((a) => a.type === 'settle'), notes: actions.filter((a) => a.type === 'note'),
    waits: actions.filter((a) => a.type === 'wait'), reads: actions.filter((a) => a.type === 'pr-state'), ledger: actions.find((a) => a.type === 'ledger')?.ledger };
}
const verbs = (r) => j(r.settles.map((a) => [a.key, a.verb]));

// ---- the rows ----
t('each verb has its own row, unset off', j(settleModes(() => null)), j(Object.fromEntries(SETTLE_ROWS.map((r) => [r, 'off']))));
t('a row reads off, shadow or on', settleModes((id) => (id === RELEASE_LANDED ? 'Shadow' : 'maybe'))[RELEASE_LANDED], 'shadow');
t('anything else is off', settleModes(() => 'maybe')[CLOSE_SUPERSEDED], 'off');
t('every verb has an id, preconditions, act and undo', [releaseLanded, closeSuperseded, dropWorktree].every((v) => SETTLE_ROWS.includes(v.id)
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'settle-wt-')));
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
  rmSync(dir, { recursive: true, force: true });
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
