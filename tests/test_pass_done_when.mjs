// suite: pass phase: the Done move the merge driver held (§4 Done when)
// layer: L1
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideDoneWhen } from '../desk/bin/pass/done-when.mjs';
import { fixOnDefault } from '../desk/bin/pass/fix-on-default.mjs';
import { decideTrackerDone } from '../desk/bin/pass/tracker-done.mjs';
import { doneWhen } from '../desk/bin/done-when.mjs';
import { shipTimes } from '../desk/bin/ship-times.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const NOW = '2026-12-01T12:00:00.000Z';
const MERGED = '2026-11-30T10:00:00Z';
const ticket = (key, fields = {}) => ({ key, state: 'done', result: { pr: 701 }, merged_at: MERGED, done_when: 'due', ...fields });
const shipped = (ticket, at = '2026-11-30T11:00:00Z') => ({ kind: 'shipped', target: 'prod', ticket, pr: 701, merged_at: MERGED, prod_at: at, url: 'https://github.com/o/r/deployments/9', deployment: { id: 9, environment: 'production', sha: 'a'.repeat(40) }, at: NOW });
const snap = (tickets, fields = {}) => {
  const records = fields.records ?? [];
  return {
    tickets: Object.fromEntries(tickets.map((x) => [x.key, x])), tracker: new Set(tickets.map((x) => x.key)), mode: 'production',
    close: 'yes', closeRow: 'jira-close-own-merged', done: 'Done', child: false, landed: () => null,
    ships: (x, pr) => shipTimes(records, x.key, pr), dry: false, now: NOW, ...fields,
  };
};
// The runner with a fake Jira: statuses by key, a transition sets one (or is refused).
function drive(s, { status = {}, refuse = false, open = [], openUnread = false, transitions = [{ id: '31', to: 'Done' }] } = {}) {
  const st = { ...status };
  const handlers = {
    set: () => {}, report: () => {}, 'close-issues': () => {},
    'open-prs': () => (openUnread ? { ok: false, prs: [], out: 'HTTP 502' } : { ok: true, prs: open }),
    status: (a) => ({ ok: true, status: st[a.key] ?? 'In Review' }),
    transitions: () => ({ ok: true, list: transitions }),
    transition: (a) => { if (refuse) return { ok: false, out: 'no such transition' }; st[a.key] = transitions.find((x) => x.id === a.id)?.to ?? a.id; return { ok: true }; },
  };
  const report = { failed: [] };
  const actions = runSteps({ name: 'done when', snapshot: () => s, decide: decideDoneWhen, handlers, report });
  return { actions, st };
}
const moves = (as) => as.filter((a) => a.type === 'transition').map((a) => `${a.key} ${a.id}`);
const sets = (as) => as.filter((a) => a.type === 'set').flatMap((a) => a.fields.map((f) => `${a.key} ${f}`));
const lines = (as, list) => as.filter((a) => a.type === 'report' && a.list === list).map((a) => a.line);

// AC3: production, with a prod_at a deployment record backs: moved to Done, read back, recorded.
{
  const { actions, st } = drive(snap([ticket('T-1')], { records: [shipped('T-1')] }));
  t('DS-1166 AC3: a held ticket live on production by a deployment record is moved to Done', moves(actions), ['T-1 31']);
  t('DS-1166 AC3: and read back before it is recorded', [st['T-1'], actions.filter((a) => a.type === 'status').length], ['Done', 2]);
  t('DS-1166 AC3: its hold is recorded done at the pass\'s time', sets(actions), [`T-1 done_when=${NOW}`]);
  t('DS-1166 AC3: the line names the deployment', lines(actions, 'advanced'), ['T-1 → Done: PR #701 is live on production (https://github.com/o/r/deployments/9) (§3 jira-close-own-merged)']);
}

// AC4: production, the merge reachable from production but no deployment record: nothing moves.
{
  const { actions } = drive(snap([ticket('T-2')], { records: [] }));
  t('DS-1166 AC4: with no deployment evidence, no Done move is made', [moves(actions), sets(actions)], [[], []]);
  const rolled = drive(snap([ticket('T-2')], { records: [shipped('T-2'), { kind: 'rolled_back', target: 'prod', ticket: 'T-2', pr: 701, merged_at: MERGED, why: 'x', at: NOW }] }));
  t('DS-1166 AC4: nor once a rollback has taken its production time away', moves(rolled.actions), []);
}

// AC5: a child of an epic not yet promoted, in either mode: nothing moves; once promoted, it does.
{
  for (const mode of ['merge', 'production']) {
    const { actions } = drive(snap([ticket('T-3')], { mode, child: true, landed: () => null, records: [shipped('T-3')] }));
    t(`DS-1166 AC5: a child not yet promoted is not moved to Done (${mode})`, [moves(actions), sets(actions)], [[], []]);
  }
  const { actions } = drive(snap([ticket('T-3')], { mode: 'merge', child: true, landed: () => ({ pr: 900, merged_at: '2026-12-01T09:00:00Z' }) }));
  t('DS-1166 AC5: at merge, once its promotion PR has merged, it is moved to Done', moves(actions), ['T-3 31']);
  t('DS-1166 AC5: the line names the promotion PR', lines(actions, 'advanced'), ['T-3 → Done: PR #701 is on the default branch by promotion PR #900 (§3 jira-close-own-merged)']);
  // A child reworked onto a PR merged after the batch's last promotion: none is to come, so it does not wait for ever.
  const late = drive(snap([ticket('T-18')], { mode: 'merge', child: true, landed: () => null, finished: true }));
  t('DS-1166 AC5: a child no promotion carries once the last has merged goes to the person once', [sets(late.actions), moves(late.actions)], [['T-18 done_when=expired'], []]);
  t('DS-1166 AC5: naming why and the command', lines(late.actions, 'waiting')[0]?.includes('after its last promotion PR') && lines(late.actions, 'waiting')[0]?.includes('desk-jira transition T-18 "Done"'), true);
  // A batch on a feature branch with no epic and no feature mode (batch.mjs start --no-epic, DS-1319): desk
  // opens no promotion PR for it, so its child goes to the person once rather than waiting for ever.
  for (const mode of ['merge', 'production']) {
    const plain = drive(snap([ticket('T-23')], { mode, child: true, landed: () => null, promotes: false, base: 'feat/x', records: [shipped('T-23')] }));
    t(`DS-1166 AC5: a child of a batch no promotion PR is opened for goes to the person once (${mode})`, [sets(plain.actions), moves(plain.actions)], [['T-23 done_when=expired'], []]);
    t(`DS-1166 AC5: naming its base and the command (${mode})`, lines(plain.actions, 'waiting')[0]?.includes('merged into feat/x, a branch desk opens no promotion PR for') && lines(plain.actions, 'waiting')[0]?.includes('desk-jira transition T-23 "Done"'), true);
  }
  const promoting = drive(snap([ticket('T-24')], { mode: 'merge', child: true, landed: () => null, promotes: true, finished: false }));
  t('DS-1166 AC5: a child of a promoting batch still waits for its promotion', [sets(promoting.actions), moves(promoting.actions)], [[], []]);
}

// Bounded: a hold the watch stopped reading, a row not yes, a refused move, and one requeued since.
{
  const old = drive(snap([ticket('T-4', { merged_at: '2026-11-10T10:00:00Z' })]));
  t('DS-1166: a production hold past the watch with no evidence goes to the person once', [sets(old.actions), moves(old.actions)], [['T-4 done_when=expired'], []]);
  t('DS-1166: naming the command', lines(old.actions, 'waiting')[0]?.includes('desk-jira transition T-4 "Done"'), true);
  const lateChild = drive(snap([ticket('T-11', { merged_at: '2026-11-01T10:00:00Z' })], { child: true, landed: () => ({ pr: 901, merged_at: '2026-11-30T09:00:00Z' }) }));
  t('DS-1166: a child promoted late is still in its watch, counted from the promotion', [sets(lateChild.actions), moves(lateChild.actions)], [[], []]);
  const staleChild = drive(snap([ticket('T-12', { merged_at: '2026-11-01T10:00:00Z' })], { child: true, landed: () => ({ pr: 902, merged_at: '2026-11-10T09:00:00Z' }) }));
  t('DS-1166: a child whose promotion is past the watch goes to the person, naming the promotion', [sets(staleChild.actions), lines(staleChild.actions, 'waiting')[0]?.includes('promotion PR #902')], [['T-12 done_when=expired'], true]);
  const ask = drive(snap([ticket('T-5')], { close: 'ask', records: [shipped('T-5')] }));
  t('DS-1166: with jira-close-own-merged not yes, nothing moves and the person is asked once', [sets(ask.actions), moves(ask.actions)], [['T-5 done_when=asked'], []]);
  const refused = drive(snap([ticket('T-6')], { records: [shipped('T-6')] }), { refuse: true });
  t('DS-1166: a refused move stays due, tried again next pass', [sets(refused.actions), lines(refused.actions, 'failed').length], [[], 1]);
  const done = drive(snap([ticket('T-7')], { records: [shipped('T-7')] }), { status: { 'T-7': 'Done' } });
  t('DS-1166: one already Done is recorded without a move', [moves(done.actions), sets(done.actions)], [[], [`T-7 done_when=${NOW}`]]);
  const requeued = drive(snap([ticket('T-8', { state: 'running' })], { records: [shipped('T-8')] }));
  t('DS-1166: a ticket requeued since its merge is left for its next merge', requeued.actions.length, 0);
  const notJira = drive({ ...snap([ticket('T-9')]), tracker: new Set() });
  t('DS-1166: a ticket the tracker does not hold drops its hold', sets(notJira.actions), ['T-9 done_when=none']);
  const dry = drive(snap([ticket('T-10')], { dry: true, records: [shipped('T-10')] }));
  t('DS-1166: a dry run moves nothing', [moves(dry.actions), sets(dry.actions)], [[], []]);
  const another = drive(snap([ticket('T-13')], { records: [shipped('T-13')] }), { open: [744] });
  t('DS-1166: another PR open on the key holds the move, as at the merge', [moves(another.actions), sets(another.actions)], [[], []]);
  const unlisted = drive(snap([ticket('T-14')], { records: [shipped('T-14')] }), { openUnread: true });
  t('DS-1166: open PRs that cannot be listed hold it too, said and tried next pass', [moves(unlisted.actions), lines(unlisted.actions, 'failed').length], [[], 1]);
  const byId = drive(snap([ticket('T-15')], { records: [shipped('T-15')] }), { transitions: [{ id: '21', to: 'In Review' }, { id: '31', to: 'Done' }] });
  t('DS-1166: the move goes by the transition that leads to Done state', [moves(byId.actions), byId.st['T-15']], [['T-15 31'], 'Done']);
  const noWay = drive(snap([ticket('T-16')], { records: [shipped('T-16')] }), { transitions: [{ id: '21', to: 'In Review' }] });
  t('DS-1166: with no transition leading to Done state, nothing moves and the person is asked once, as the tracker Done step asks', [moves(noWay.actions), sets(noWay.actions), lines(noWay.actions, 'waiting')[0]?.includes('no transition from In Review leads to Done')], [[], ['T-16 done_when=asked'], true]);
  // Requeued onto a new PR, its old merge's hold acts on nothing until that PR merges (round 5 C1).
  const reworked = drive(snap([ticket('T-17', { merge: { pr: 701, at: MERGED }, result: { pr: 702 } })], { mode: 'merge', child: true, landed: () => ({ pr: 903, merged_at: '2026-12-01T09:00:00Z' }) }));
  t('DS-1166: a ticket requeued onto a new PR is not moved on its earlier merge, though it reads done', [moves(reworked.actions), sets(reworked.actions)], [[], []]);
  const remerged = drive(snap([ticket('T-18', { merge: { pr: 702, at: '2026-12-01T08:00:00Z' }, result: { pr: 702 } })], { records: [{ ...shipped('T-18'), pr: 702 }] }));
  t('DS-1166: once the new PR merges, the deployment of that PR moves it', moves(remerged.actions), ['T-18 31']);
  const stale = drive(snap([ticket('T-19', { merge: { pr: 702, at: '2026-12-01T08:00:00Z' }, result: { pr: 702 } })], { records: [shipped('T-19')] }));
  t('DS-1166: the first PR\'s deployment does not move it once a later PR merged', moves(stale.actions), []);
  // Round 7 P1: a merge record naming no PR does not date the held PR's merge (post-merge.mjs prMergedAt).
  const unnamed = ticket('T-26', { merge: { at: '2026-11-10T10:00:00Z' }, result: { pr: 702 }, pr_status: { pr: 702, merged_at: '2026-11-30T10:00:00Z' } });
  const fresh = drive(snap([unnamed]));
  t('DS-1166: a merge record naming no PR does not expire the hold early; its PR status dates the merge', sets(fresh.actions), []);
  const asked = [];
  drive(snap([unnamed], { child: true, landed: (x, pr) => { asked.push(pr); return null; } }));
  t('DS-1166: the promotion is looked up for the held PR', asked, [702]);
}

// The tracker Done step every merge owes (pass/tracker-done.mjs) leaves a held move to this step.
{
  const merged = (key, fields = {}) => ({ key, state: 'done', result: { pr: 701 }, merge: { pr: 701 }, merged_at: MERGED, tracker_done: 'due', ...fields });
  const tsnap = (tk, fields = {}) => ({ tickets: { [tk.key]: tk }, tracker: new Set([tk.key]), dry: false, repo: 'o/r', now: NOW, comment: 'yes', commentRow: 'jira-comment', close: 'yes', closeRow: 'jira-close-own-merged', done: 'Done', mode: 'merge', child: false, ...fields });
  const tdrive = (s) => runSteps({ name: 'tracker Done step', snapshot: () => s, decide: decideTrackerDone, report: { failed: [] }, handlers: {
    set: () => {}, report: () => {}, out: () => {}, ask: () => {}, 'close-issues': () => {}, 'post-once': () => ({ ok: true, posted: true }),
    status: () => ({ ok: true, status: 'In Review' }), 'open-prs': () => ({ ok: true, prs: [] }),
    transitions: () => ({ ok: true, list: [{ id: '31', to: 'Done' }] }), transition: () => ({ ok: true }),
  } });
  const cases = [
    ['one the merge driver held', merged('T-20', { done_when: 'due' }), {}, ['T-20 tracker_done=none']],
    ['one merged outside the driver, Done when production', merged('T-21'), { mode: 'production' }, ['T-21 tracker_done=none', 'T-21 done_when=due']],
    ['a batch child merged outside the driver', merged('T-22'), { child: true }, ['T-22 tracker_done=none', 'T-22 done_when=due']],
    ['any, while Done when is unread', merged('T-23'), { mode: 'unread' }, ['T-23 tracker_done=none', 'T-23 done_when=due']],
  ];
  for (const [what, tk, f, want] of cases) {
    const as = tdrive(tsnap(tk, f));
    t(`DS-1166: the tracker Done step hands ${what} to the Done when step, moving nothing`, [moves(as), sets(as)], [[], want]);
  }
  const plain = tdrive(tsnap(merged('T-24')));
  t('DS-1166: at merge, on the default branch, the tracker Done step still moves it', moves(plain), ['T-24 31']);
  const old = tdrive(tsnap(merged('T-25', { done_when: '2026-11-01T00:00:00.000Z' })));
  t('DS-1166: a hold made on an earlier merge does not hold this one', moves(old), ['T-25 31']);
}

// A ticket finished with no PR as already fixed closes under §3 jira-close, once the fix is on the
// default branch, whatever §4 Done when says.
{
  const fixed = (key, fields = {}) => ({ key, state: 'done', result: { pr: null }, tracker_done: 'due', already_fixed: { pr: 3010 }, ...fields });
  const run = (tk, { at = { ok: true, on: true, commit: 'c'.repeat(40) }, open = [], snapFields = {} } = {}) => {
    let status = 'To Do';
    return runSteps({ name: 'tracker Done step', decide: decideTrackerDone, report: { failed: [] },
      snapshot: () => ({ tickets: { [tk.key]: tk }, tracker: new Set([tk.key]), dry: false, repo: 'o/r', now: NOW, comment: 'yes', commentRow: 'jira-comment', close: 'no', closeRow: 'jira-close-own-merged', fixClose: 'yes', fixCloseRow: 'jira-close', done: 'Done', mode: 'merge', child: false, ...snapFields }),
      handlers: { set: () => {}, report: () => {}, out: () => {}, ask: () => {}, 'close-issues': () => {}, 'post-once': () => ({ ok: true, posted: true }), status: () => ({ ok: true, status }),
        'open-prs': () => ({ ok: true, prs: open }), 'fix-on-default': () => at, transitions: () => ({ ok: true, list: [{ id: '31', to: 'Done' }] }), transition: () => { status = 'Done'; return { ok: true }; } } });
  };
  const bodies = (as) => as.filter((a) => a.type === 'post-once').map((a) => a.body);
  const asked = (as) => as.filter((a) => a.type === 'ask').length;
  t('DS-1976 it is moved under Done when production too, not held for a deployment', moves(run(fixed('T-30'), { snapFields: { mode: 'production' } })), ['T-30 31']);
  const sha = run(fixed('T-31', { already_fixed: { commit: 'abf579d6a' } }));
  t('DS-1976 AC2 a fix named by commit is moved, its comment linking the commit', [moves(sha), bodies(sha)],
    [['T-31 31'], ['Already fixed by commit abf579d6a: https://github.com/o/r/commit/abf579d6a. Moved to Done. (T-31/desk-autopilot already fixed by commit abf579d6a)']]);
  const unread = run(fixed('T-32'), { at: { ok: false, out: 'HTTP 502' } });
  t('DS-1976 a fix that could not be read leaves it due for the next pass', [moves(unread), sets(unread), lines(unread, 'failed').length], [[], [], 1]);
  const vague = run(fixed('T-33', { already_fixed: { unread: 'DS-1921' } }));
  t('DS-1976 one naming nothing desk can read is put to the person once', [moves(vague), sets(vague), asked(vague)], [[], [`T-33 tracker_done=${NOW}`], 1]);
  const parked = run(fixed('T-34', { state: 'parked' }));
  t('DS-1976 AC4 one parked since is not moved, and stays owed', [moves(parked), sets(parked)], [[], []]);
  t('DS-1976 another PR open on the key holds the close', moves(run(fixed('T-35'), { open: [44] })), []);

  const MC = 'd'.repeat(40);
  const on = (fix, pr, commitOn = () => ({ holds: true })) => fixOnDefault(fix, { branch: 'main', readPr: (n, said) => (typeof pr === 'function' ? pr(said) : pr), commitOn });
  const notThere = () => ({ holds: false }), noGit = () => { throw new Error('git fetch main: x'); };
  t('DS-1976 a PR merged into the default branch is on it', on({ pr: 1 }, { state: 'MERGED', base: 'main', merge_commit: MC }), { ok: true, on: true, commit: MC });
  t('DS-1976 one merged into another branch is, once its merge commit is', [undefined, notThere].map((c) => on({ pr: 1 }, { state: 'MERGED', base: 'epic/x', merge_commit: MC }, c).on), [true, false]);
  t('DS-1976 a commit not on the branch is not on it', on({ commit: 'abf579d6a' }, null, notThere), { ok: true, on: false, why: 'commit abf579d6a is not on main' });
  t('DS-1976 a git read that cannot say, or a failed PR read, is unread', [on({ commit: 'abf579d6a' }, null, noGit).ok, on({ pr: 1 }, (w) => { w.failed('HTTP 502'); return null; }).ok], [false, false]);
  t('DS-1976 a PR GitHub does not have is not on it', on({ pr: 1 }, (w) => { w.failed('GraphQL: Could not resolve to a PullRequest with the number of 1.'); return null; }).on, false);
}

// Each line asking for a move or a check by hand is the step of whoever has the ticket (pass/causes.mjs saidCause).
{
  const asks = (as) => as.filter((a) => a.type === 'report' && a.list === 'waiting').map((a) => [a.key, a.cause, a.whose === true]);
  const base = { mode: 'merge', child: true, landed: () => null };
  t('DS-1861 AC2: each Done when line on a ticket goes to its owner', [
    drive(snap([ticket('W-1')], { ...base, promotes: false, base: 'feat/x' })), drive(snap([ticket('W-2')], { ...base, finished: true })), drive(snap([ticket('W-3', { merged_at: '2026-11-10T10:00:00Z' })])),
    drive(snap([ticket('W-4')], { close: 'ask', records: [shipped('W-4')] })), drive(snap([ticket('W-5')], { records: [shipped('W-5')] }), { transitions: [{ id: '21', to: 'In Review' }] }),
  ].flatMap((r) => asks(r.actions)), [['W-1', 'step', true], ['W-2', 'step', true], ['W-3', 'step', true], ['W-4', 'grant', true], ['W-5', 'step', true]]);
  const tk = { key: 'W-6', state: 'done', result: { pr: 701 }, merge: { pr: 701 }, merged_at: MERGED, tracker_done: 'due' };
  const as = runSteps({ name: 'tracker Done step', snapshot: () => ({ tickets: { 'W-6': tk }, tracker: new Set(['W-6']), dry: false, repo: 'o/r', now: NOW, comment: 'yes', commentRow: 'jira-comment', close: 'yes', closeRow: 'jira-close-own-merged', done: 'Done', mode: 'merge', child: false }), decide: decideTrackerDone, report: { failed: [] }, handlers: {
    set: () => {}, report: () => {}, out: () => {}, ask: () => {}, 'close-issues': () => {}, 'post-once': () => ({ ok: true, posted: true }), status: () => ({ ok: true, status: 'In Review' }), 'open-prs': () => ({ ok: true, prs: [] }),
    transitions: () => ({ ok: true, list: [{ id: '31', to: 'Done' }] }), transition: () => ({ ok: true }) } });
  t('DS-1861 AC2: so does a sent move that reads back undone', asks(as), [['W-6', 'step', true]]);
}

// The row: production only where §4 Production is set, otherwise merge.
{
  const rows = (o) => (id) => o[id];
  t('DS-1166: done-when unset reads as merge', doneWhen(rows({})), 'merge');
  t('DS-1166: production with §4 Production set reads as production', doneWhen(rows({ 'done-when': 'production', production: 'https://example.com' })), 'production');
  t('DS-1166: production with §4 Production none reads as merge', doneWhen(rows({ 'done-when': 'production', production: 'none' })), 'merge');
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
