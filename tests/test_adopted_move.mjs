// suite: adopted move (an adopted PR's ticket goes to §4 Review state once the merge driver merges it)
// layer: L2
// adopted-move.mjs's adoptedMove against a fake desk-jira: the ticket's status and its category, the
// transitions it lists, and the move, read back. DS-1320.
import { adoptedMove } from '../desk/bin/adopted-move.mjs';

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
    [`PR #4063 merged, and SV-4458 (an adopted PR's ticket) is still To Do, and config §3 jira-transition is "${perm ?? 'unset'}": move it to Review/QA with desk-jira transition SV-4458 <the transition to Review/QA> (desk-jira transitions SV-4458 lists them)`]);
  t(`AC2 jira-transition ${perm ?? 'unset'}: the log says so`, r.lines, [`adopted, left in To Do: config §3 jira-transition is ${perm ?? 'unset'}, so the move to Review/QA is on needs-you`]);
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
t('no transition to Review/QA puts the move on needs-you', [w.moved(), r.asks.length, r.lines[0]], [[], 1, 'adopted, not moved: no transition from To Do leads to Review/QA — on needs-you']);
w = world({ moves: false });
r = adoptedMove({ ...base, run: w.run });
t('a refused transition puts the move on needs-you', [r.asks.length, r.lines[0]], [1, 'adopted, not moved to Review/QA: the transition was refused (HTTP 400 not allowed) — on needs-you']);
w = world({ sticks: false });
r = adoptedMove({ ...base, run: w.run });
t('a move that does not read back is on needs-you', [r.asks.length, r.lines[0]], [1, 'adopted, transition to Review/QA sent but it reads To Do — on needs-you']);

console.log(fails ? `${fails} FAILED` : 'adopted move: all checks passed');
process.exit(fails ? 1 : 0);
