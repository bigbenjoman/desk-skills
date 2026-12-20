// suite: adopted move (an adopted PR's ticket goes to §4 Review state once the merge driver merges it)
// layer: L1
// adopted-move.mjs's adoptedWrapUp (pass/review-move.mjs adoptedMove run with desk-jira) against a fake
// desk-jira: the ticket's status and its category, the transitions it lists, and the move, read back. Then
// the pass's Done step, which runs the same move for a merge the driver did not wrap up.
import { adoptedWrapUp as adoptedMove } from '../desk/bin/adopted-move.mjs';
import { decideTrackerDone } from '../desk/bin/pass/tracker-done.mjs';
import { decideTrackerSteps } from '../desk/bin/pass/tracker-steps.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// status: the ticket's status name ('fail' for a refused read); category its statusCategory key (null
// leaves it out); to: the targets its transitions list; moves: whether a transition is accepted; sticks:
// whether the move reads back.
function world({ status = 'To Do', category = 'new', to = ['In Progress', 'Review/QA', 'Done'], moves = true, sticks = true } = {}) {
  const calls = [];
  let now = status, cat = category;
  const run = (cmd, args) => {
    calls.push(`${cmd} ${args.join(' ')}`);
    if (args[0] === 'get') {
      if (now === 'fail') return { ok: false, out: '', err: 'HTTP 502' };
      return { ok: true, out: JSON.stringify({ fields: { status: { name: now, ...(cat ? { statusCategory: { key: cat } } : {}) } } }), err: '' };
    }
    if (args[0] === 'transitions') return { ok: true, out: to.map((x, i) => `${21 + i}\tGo ${x}\t-> ${x}`).join('\n') + '\n', err: '' };
    if (args[0] === 'transition') {
      if (!moves) return { ok: false, out: '', err: 'HTTP 400 not allowed' };
      if (sticks) { now = to[Number(args[2]) - 21]; cat = 'indeterminate'; }
      return { ok: true, out: `${args[1]} -> ${now}`, err: '' };
    }
    return { ok: false, out: '', err: `unexpected ${cmd} ${args.join(' ')}` };
  };
  return { run, calls, moved: () => calls.filter((c) => c.startsWith('desk-jira transition ')) };
}
const ADOPTED = { key: 'SV-4458', adopted: true, adopted_ticket: true, result: { pr: '4063' } };
const base = { key: 'SV-4458', pr: 4063, ticket: ADOPTED, perm: 'yes', review: 'Review/QA', done: 'Done', inProgress: 'In Progress' };

// AC1: To Do, jira-transition yes → moved to Review/QA by the transition whose target it is, logged.
let w = world();
let r = adoptedMove({ ...base, run: w.run });
t('AC1 a To Do adopted ticket is moved by the transition to Review/QA', w.moved(), ['desk-jira transition SV-4458 22']);
t('AC1 the move is logged, read back', r, { lines: ['adopted, moved from To Do to Review/QA (read back; §3 jira-transition)'], asks: [] });
t('AC1 its status is read again after the move', w.calls.filter((c) => c.startsWith('desk-jira get')).length, 2);

w = world({ status: 'In Progress', category: 'indeterminate' });
r = adoptedMove({ ...base, run: w.run });
t('AC1 an In Progress adopted ticket is moved too', [w.moved(), r.lines], [['desk-jira transition SV-4458 22'], ['adopted, moved from In Progress to Review/QA (read back; §3 jira-transition)']]);

w = world({ status: 'To Do', category: null });
r = adoptedMove({ ...base, run: w.run });
t('AC1 To Do with no status category in the response is still moved', w.moved(), ['desk-jira transition SV-4458 22']);

// AC2: jira-transition not yes → nothing moved, the move on needs-you with its command.
for (const perm of ['ask', 'no', 'never', null]) {
  w = world();
  r = adoptedMove({ ...base, perm, run: w.run });
  t(`AC2 jira-transition ${perm ?? 'unset'}: nothing moved`, w.moved(), []);
  t(`AC2 jira-transition ${perm ?? 'unset'}: the move is on needs-you with its command`, r.asks,
    [`PR #4063 merged, and SV-4458 (an adopted PR's ticket) is still To Do: config §3 jira-transition is "${perm ?? 'unset'}": move it to Review/QA with desk-jira transition SV-4458 <the transition to Review/QA> (desk-jira transitions SV-4458 lists them)`]);
  t(`AC2 jira-transition ${perm ?? 'unset'}: the log says so`, r.lines, [`adopted, left in To Do: config §3 jira-transition is "${perm ?? 'unset'}", so the move to Review/QA is on needs-you`]);
}

// Statuses left as they are: already there, past it, closed, or one this step does not own.
for (const [status, category] of [['Review/QA', 'indeterminate'], ['Done', 'done'], ["Won't Do", 'done']]) {
  w = world({ status, category });
  r = adoptedMove({ ...base, run: w.run });
  t(`a ticket already ${status} is not moved, nor asked about`, [w.moved(), r], [[], { lines: [`adopted, already ${status}`], asks: [] }]);
}
w = world({ status: 'Blocked', category: 'indeterminate' });
r = adoptedMove({ ...base, run: w.run });
t('a ticket in another working status is left and logged, not moved', [w.moved(), r], [[], { lines: ['adopted, left in Blocked: only a ticket To Do or In Progress is moved to Review/QA'], asks: [] }]);

// Not adopted, or adopted with no ticket: a worker's own PR moved its ticket at Stage 8, so nothing here.
w = world();
r = adoptedMove({ ...base, ticket: { key: 'SV-4458', result: { pr: '4063' } }, run: w.run });
t('a worker\'s own PR: nothing read, nothing moved', [w.calls, r], [[], { lines: [], asks: [] }]);
w = world();
r = adoptedMove({ ...base, ticket: null, run: w.run });
t('no queue record: nothing read', w.calls, []);

// No §4 Review state: nothing to move to.
for (const review of ['', 'none', 'TODO']) {
  w = world();
  r = adoptedMove({ ...base, review, run: w.run });
  t(`§4 Review state "${review}": nothing read, the log says so`, [w.calls, r.lines], [[], ['adopted, not moved: config §4 Review state is not set']]);
}

// What cannot be done goes to needs-you.
w = world({ status: 'fail' });
r = adoptedMove({ ...base, run: w.run });
t('an unreadable status puts the move on needs-you', [w.moved(), r.asks.length, r.lines[0]], [[], 1, 'adopted, not moved to Review/QA: its status could not be read (HTTP 502) — on needs-you']);
w = world({ to: ['In Progress', 'Done'] });
r = adoptedMove({ ...base, run: w.run });
t('no transition to Review/QA puts the move on needs-you', [w.moved(), r.asks.length, r.lines[0]], [[], 1, 'adopted, left in To Do: no transition from To Do leads to Review/QA, so the move to Review/QA is on needs-you']);
w = world({ moves: false });
r = adoptedMove({ ...base, run: w.run });
t('a refused transition puts the move on needs-you', [r.asks.length, r.lines[0]], [1, 'adopted, not moved to Review/QA: the move to Review/QA was refused (HTTP 400 not allowed) — on needs-you']);
w = world({ sticks: false });
r = adoptedMove({ ...base, run: w.run });
t('a move that does not read back is on needs-you', [r.asks.length, r.lines[0]], [1, 'adopted, transition to Review/QA sent but it reads To Do — on needs-you']);

// ---- the pass's Done step: a merge the driver did not wrap up (its merge call timed out, say) ---------
// decideTrackerDone runs the same adopted move where it will not close the ticket itself.
function runPass(decide, snap, w) {
  const acts = [];
  const handlers = {
    status: (a) => { const r = w.run('desk-jira', ['get', a.key, '--json']); const f = r.ok ? JSON.parse(r.out).fields.status : null; return { ok: r.ok, status: f?.name ?? null, category: f?.statusCategory?.key ?? null, out: r.err }; },
    transitions: (a) => { const r = w.run('desk-jira', ['transitions', a.key]); return { ok: r.ok, list: r.out.split('\n').filter(Boolean).map((l) => l.split('\t')).map((c) => ({ id: c[0], to: c[2].replace(/^-> /, '') })) }; },
    transition: (a) => { const r = w.run('desk-jira', ['transition', a.key, a.id]); return { ok: r.ok, out: r.err }; },
    'open-prs': () => ({ ok: true, prs: snap.openPrs ?? [] }),
    'post-once': () => ({ ok: true, posted: true }),
  };
  const gen = decide(snap);
  let step = gen.next();
  while (!step.done) { const a = step.value; acts.push(a); step = gen.next(handlers[a.type] ? handlers[a.type](a) : undefined); }
  return acts;
}
const passSnap = (t, over = {}) => ({ tickets: { [t.key]: t }, dry: false, tracker: new Set([t.key]), repo: 'acme/studia-web', now: '2026-12-02T20:00:00Z',
  comment: 'yes', commentRow: 'jira-comment', close: 'ask', closeRow: 'jira-close-own-merged', move: 'yes', moveRow: 'jira-transition',
  done: 'Done', review: 'Review/QA', inProgress: 'In Progress', ...over });
const DUE = { ...ADOPTED, tracker_done: 'due', merge: { pr: 4063 } };
w = world();
let acts = runPass(decideTrackerDone, passSnap(DUE), w);
const outs = (as) => as.filter((a) => a.type === 'out').map((a) => a.line);
const asksOf = (as) => as.filter((a) => a.type === 'ask').map((a) => a.text);
t('gap: the pass moves an adopted To Do ticket the driver did not wrap up', [w.moved(), outs(acts)], [['desk-jira transition SV-4458 22'], ['SV-4458 PR #4063 merged: adopted, moved from To Do to Review/QA (read back; §3 jira-transition)']]);
t('gap: its Done ask then names the status it is in now', asksOf(acts).length === 1 && asksOf(acts)[0].startsWith('PR #4063 merged, and SV-4458 is still Review/QA: config §3 jira-close-own-merged is "ask"'), true);
w = world();
acts = runPass(decideTrackerDone, passSnap(DUE, { move: 'ask' }), w);
t('gap AC2: with jira-transition ask the pass puts the move on needs-you, with the driver\'s text', [w.moved(), asksOf(acts)[0]],
  [[], 'PR #4063 merged, and SV-4458 (an adopted PR\'s ticket) is still To Do: config §3 jira-transition is "ask": move it to Review/QA with desk-jira transition SV-4458 <the transition to Review/QA> (desk-jira transitions SV-4458 lists them)']);
w = world({ status: 'Review/QA', category: 'indeterminate' });
acts = runPass(decideTrackerDone, passSnap(DUE), w);
t('a ticket the driver already moved is not moved again, and no adopted line is printed', [w.moved(), outs(acts).filter((l) => l.includes('adopted'))], [[], []]);
w = world();
acts = runPass(decideTrackerDone, passSnap(DUE, { close: 'yes' }), w);
t('where the Done step closes it, it goes straight to Done, not via Review/QA', w.moved(), ['desk-jira transition SV-4458 23']);
w = world();
acts = runPass(decideTrackerDone, passSnap({ ...DUE, adopted: undefined, adopted_ticket: undefined }), w);
t('a worker\'s own PR: the Done step moves nothing to Review/QA', w.moved(), []);

// The cloud tracker steps make their move by the same shared step, as before.
w = world({ status: 'In Progress', category: 'indeterminate' });
acts = runPass(decideTrackerSteps, passSnap({ key: 'SV-4458', tracker_steps: 'due', result: { pr: '4063' } }), w);
t('cloud tracker steps still move to Review/QA', [w.moved(), acts.filter((a) => a.type === 'report').map((a) => a.line)], [['desk-jira transition SV-4458 22'], ['SV-4458 cloud PR #4063 → tracker: commented the link to PR #4063, and moved it from In Progress to Review/QA']]);
w = world();
acts = runPass(decideTrackerSteps, passSnap({ key: 'SV-4458', tracker_steps: 'due', result: { pr: '4063' } }, { move: 'no' }), w);
t('cloud tracker steps at jira-transition no read no status and leave the move to the person', [w.calls.filter((c) => c.includes(' get ')), acts.filter((a) => a.type === 'report' && a.list === 'waiting').map((a) => a.line)],
  [[], ['SV-4458: cloud PR #4063\'s tracker step is yours: config §3 jira-transition is "no": move it to Review/QA with desk-jira transition SV-4458 <the transition to Review/QA> (desk-jira transitions SV-4458 lists them)']]);
{
  // DS-1783 AC2: a ticket the PR status step recorded done on its green PR, clean at its head, before its Stage 8.
  w = world({ status: 'In Progress', category: 'indeterminate' });
  acts = runPass(decideTrackerSteps, passSnap({ key: 'SV-4458', tracker_steps: 'due', tracker_by: 'pass', result: { pr: 4063 } }), w);
  const post = acts.find((a) => a.type === 'post-once');
  t('DS-1783 AC2 the pass comments the PR link with Stage 8\'s marker, once per PR link, and moves it to Review/QA',
    [post?.mark, post?.body, w.moved()],
    ['https://github.com/acme/studia-web/pull/4063', 'PR #4063, green and clean-reviewed at its head, recorded done by the pass to merge without waiting for a worker: https://github.com/acme/studia-web/pull/4063 SV-4458/desk-ticket', ['desk-jira transition SV-4458 22']]);
}

console.log(fails ? `${fails} FAILED` : 'adopted move: all checks passed');
process.exit(fails ? 1 : 0);
