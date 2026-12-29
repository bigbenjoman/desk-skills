// suite: pass phase: report (base drift, the report's lines, the groups and the verdict)
// layer: L1
import {
  agedPark,
  leftToPass,
} from '../desk/bin/batch-state.mjs';
import { HELD_PREFIX } from '../desk/bin/batch-state.mjs';
import { hoursMs } from '../desk/bin/claims.mjs';
import { deciderItems } from '../desk/bin/decider.mjs';
import {
  findingEntry,
  parseFinding,
} from '../desk/bin/desk-findings.mjs';
import {
  entryKey,
  inputsHash,
  lookup,
} from '../desk/bin/not-now.mjs';
import { causedReport } from '../desk/bin/pass/causes.mjs';
import {
  blockedOf,
  crashVerdict,
  decideDrift,
  decideGroups,
  decidePutOffRefresh,
  decideReportLines,
  decideReportOpening,
  decideVerdict,
  decideVerdictLines,
  driftCandidates,
  heldGreenPushes,
  heldRoots,
  heldText,
  holdOf,
  lockHeldLine,
  mergeGapLine,
  mergeGaps,
  promisesPass,
  unexplainedFinding,
  verdictOf,
  verdictPushes,
  whyIdle,
} from '../desk/bin/pass/report.mjs';
import { priorityHoldLine } from '../desk/bin/spawn-order.mjs';
import {
  lockGate,
  lockQueue,
} from '../desk/bin/suite-wait.mjs';
import * as SO from '../desk/bin/step-owner.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
import { scratch } from './scratch.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
// A generator decision's actions, each yield given back what `answer` returns for it.
const drive = (steps, answer) => { const acts = []; for (let r = steps.next(); !r.done; r = steps.next(answer(r.value))) acts.push(r.value); return acts; };
const lines = (acts) =>acts.filter((a) => a.type === 'out' || a.type === 'line').map((a) => a.line);

const NOW = Date.parse('2026-11-18T12:00:00.000Z');
const byKey = (list) => Object.fromEntries(list.map((x) => [x.key, x]));
const emptyReport = () => ({ advanced: [], parked: [], done: [], failed: [], spawned: [], waiting: [], quiet: [], stalled: [], personStalls: [], outOfScope: [], paused: [], unrecognised: [], putOff: [], clears: [], inputs: [], recovered: [] });
const registry = (read, why = null) => ({ read, why, sessions: read ? [] : null, liveSids: read ? new Set() : null });

// ---- what the report leaves to the next pass
{
  const says = [
    'promotion PR #5: its checks could not be read; the next pass tries again',
    'epic PR #7: review try 1 of 2 starts once a worker may (none may this pass: memory: 2.0G available)',
    'epic PR #7: review try 1 of 2 waits on the base worktree',
    'promotion PR #5: tests fails; check try 1 of 2 waits on the base gate running in the base worktree',
    'BASE GATE: waits on the base sync, which waits for the preview-build slot (X-1); a later pass starts it',
  ];
  t('a failed read, or work that waits for a worker or the base worktree, is left to the next pass', j(says.map((l) => promisesPass(['x', l]))), j(says.map(() => true)));
  t('what waits on a person or a merge is not', promisesPass(['EPIC PR: #7 stays draft: its review tries are spent. Review it yourself', 'epic PR #7: out of draft; the merge driver merges it once it is green', 'none may this pass']), false);
}

// ---- base drift
{
  const tickets = byKey([
    { key: 'A', state: 'running', worktree: '/wt/A' },
    { key: 'B', state: 'done', worktree: '/wt/B' },
    { key: 'C', state: 'triaged' },
    { key: 'D', state: 'parked', worktree: '/wt/D' },
    { key: 'E', state: 'running', worktree: '/wt/E' },
    { key: 'F', state: 'running', worktree: '/wt/F' },
  ]);
  t('only tickets still being worked, with a worktree, are counted', j(driftCandidates({ tickets }).map((x) => x.key)), '["A","D","E","F"]');
  const acts = decideDrift({ tickets, branch: 'main', behind: { A: '3', D: '0', E: 'fatal: not a git repository' } });
  t('a worktree behind the default branch is a drift line; level, unreadable or missing ones are not', j(acts),
    j([{ type: 'drift', key: 'A', line: 'A is 3 behind main' }]));
}

// ---- the report's opening
const opening = (fields = {}) => ({
  tickets: {}, registry: registry(true), now: NOW, report: emptyReport(),
  baseLines: [], maintLines: [], dateLines: [], linkLines: [], epicLines: [],
  incidentalBad: null, appendOnlyBad: null, fileBudgetBad: null, conflictRecordBad: null, conflicts: [], unreadableQueues: [],
  concurrency: 2, eligible: 0, queueBin: '/bin/queue.mjs', ...fields,
});
{
  const report = { ...emptyReport(), spawned: ['S'], advanced: ['A1', 'A2'] };
  const got = lines(decideReportOpening(opening({ registry: registry(false, 'its file is not JSON'), report, baseLines: ['base: synced'] })));
  t('AC1 a registry marked unread opens the list of changes, saying no ticket was advanced', got[0], '! could not read the session registry — no ticket was advanced this pass: its file is not JSON');
  t('AC1 and the rest follow it', j(got.slice(1)), j(['base: synced', 'spawned: S', 'advanced: A1 | A2']));
  t('a registry that was read says nothing of it', j(lines(decideReportOpening(opening()))), '[]');
}
{
  const report = { ...emptyReport(), failed: ['F1'], done: ['D1', 'D2'], advanced: ['A1'], spawned: ['S1'] };
  t('AC2 spawned, advanced, done and failed are printed under those labels, in that order',
    j(lines(decideReportOpening(opening({ report })))), j(['spawned: S1', 'advanced: A1', 'done: D1 | D2', 'failed: F1']));
}
{
  const report = { ...emptyReport(), done: ['D'], outOfScope: ['X: a.js', 'Y: b.js'], paused: ['P1', 'P2'], unrecognised: ['odd'], stalled: ['S: 3 passes'], quiet: ['Q1', 'Q2'] };
  const got = lines(decideReportOpening(opening({
    report, baseLines: ['b'], maintLines: ['m'], dateLines: ['d'], linkLines: ['l'], epicLines: ['e1', 'e2'],
    incidentalBad: 'bad incidental', appendOnlyBad: 'bad append', fileBudgetBad: 'bad budget', conflictRecordBad: 'not JSON',
    conflicts: [{ file: 'f.mjs', configured: 3, now: 1, recent: 4 }, { file: 'g.mjs', configured: 2, now: 2, recent: 1 }],
    unreadableQueues: ['other: unreadable'], concurrency: 0, eligible: 2,
  })));
  t('every opening line, in the order the pass gives them', j(got), j([
    'b', 'm', 'd', 'l', 'done: D', 'out of triaged scope (report only):\n  X: a.js\n  Y: b.js',
    'scope: bad incidental — read as the default (lockfiles)',
    'collisions: bad append — read as none, so a shared append-only file still collides',
    'collisions: bad budget — read as 1 for every file, so no two tickets naming one file run at once',
    'collisions: the conflict record was not read (not JSON), so every file runs at its configured budget',
    'collisions: f.mjs runs 1 of its configured 3, after 4 merge-time conflict(s) in the last 7 days',
    'ports: other: unreadable — its running workers\' ports were not skipped',
    'e1', 'e2', 'paused on the usage limit: P1 | P2',
    'unrecognised usage-limit event: odd — not read as a pause, so the stall check applies as before',
    'STALLED:\n  S: 3 passes', 'quiet: Q1, Q2',
    'paused: new spawns are paused by the batch\'s worker count (concurrency 0); 2 triaged ticket(s) wait. Resume with node /bin/queue.mjs set-batch concurrency=<n> concurrency_by=user',
  ]));
  t('a worker count of 0 with nothing triaged waiting is not a pause', j(lines(decideReportOpening(opening({ concurrency: 0, eligible: 0 })))), '[]');
}
{
  const got = lines(decideReportOpening(opening({ fileBudgetBad: 'bad budget', budgetUnread: ['/q/XB-1/queue.json is not valid JSON (x)'], conflictRecordBad: 'not JSON' })));
  t('DS-664 AC4 each other batch whose queue did not read is named after the budget row, as not counted toward the per-file budget', j(got), j([
    'collisions: bad budget — read as 1 for every file, so no two tickets naming one file run at once',
    'collisions: /q/XB-1/queue.json is not valid JSON (x) — that batch\'s running tickets were not counted toward the per-file budget',
    'collisions: the conflict record was not read (not JSON), so every file runs at its configured budget',
  ]));
}

// ---- the report's lines after the promotion ledger
const after = (fields = {}) => ({
  tickets: {}, registry: registry(true), now: NOW, report: emptyReport(), drift: [], answerBin: '/bin/answer.mjs',
  base: null, source: 'main', promotion: undefined, overrides: [], overridesSeen: [], reviewClash: null, reviewSeen: '',
  blocked: [], heldBack: [], resumeRows: [], register: { ok: true, entries: new Map() }, askedAgain: [], ...fields,
});
{
  const heldBack = [{ key: 'H-1', holds: [{ file: 'pass.mjs', by: ['R-1'], elsewhere: [{ key: 'X-1', label: 'batch XB-1' }, { key: 'X-2', label: 'the standing batch' }], k: 3 }] }];
  t('DS-664 AC1 a held ticket names the tickets running in other batches after its own batch\'s, each with its batch',
    lines(decideReportLines(after({ heldBack })))[0], 'held back by a collision: H-1 (pass.mjs has 3 running of its 3: R-1, X-1 in batch XB-1, X-2 in the standing batch)');
}
{
  const tickets = byKey([
    { key: 'H', merged_at: '2026-11-18T10:00:00Z', promotion_hold: 'run the migration', result: { pr: 9 } },
    { key: 'G', merged_at: '2026-11-18T09:00:00Z', promotion_hold: 'old', result: { pr: 8 } },
  ]);
  const report = causedReport({ ...emptyReport(), waits: [] });
  report.say('answer', 'W: earlier');
  const acts = decideReportLines(after({ tickets, base: 'feat/x', promotion: { pr: 40, since: '2026-11-18T09:30:00Z' }, report }));
  t('a merge hold since the last promotion is waiting on the person, after what was already waiting, each saying why it is theirs', j(acts), j([
    { type: 'report', list: 'waiting', cause: 'step', line: 'promotion PR #40: only a person merges it, after the §4 Merge holds its children carry — H (#9): run the migration' },
    { type: 'out', line: 'WAITING ON YOU:\n  W: earlier (yours: an answer only you can give)\n  promotion PR #40: only a person merges it, after the §4 Merge holds its children carry — H (#9): run the migration (yours: a step only you can take)' },
  ]));
  const approval = { cause: 'others-step', who: 'Chris Anthony', said: 'Its approval is not yours to give.' };
  const held = 'promotion PR #40: only a person merges it, after the §4 Merge holds its children carry — H (#9): run the migration. Its approval is not yours to give.';
  t('DS-1861 AC1 one whose approval the person cannot give is its reviewer\'s step, not under WAITING ON YOU', j(decideReportLines(after({ tickets, base: 'feat/x', promotion: { pr: 40, since: '2026-11-18T09:30:00Z' }, approval }))), j([
    { type: 'report', list: 'waiting', cause: approval, line: held },
    { type: 'out', line: `waiting, nothing for you to do:\n  ${held} (Chris Anthony's step, not yours)` },
  ]));
  t('with no promotion PR yet, the hold names the base and the default branch',
    lines(decideReportLines(after({ tickets, base: 'feat/x' })))[0].split(':')[0], 'WAITING ON YOU');
  t('...and its line', decideReportLines(after({ tickets, base: 'feat/x' }))[0].line.slice(0, 18), 'feat/x into main: ');
  t('a promotion recorded merged holds nothing', j(decideReportLines(after({ tickets, base: 'feat/x', promotion: { pr: 40, merged: [{ pr: 40 }] } }))), '[]');
  t('a batch with no base of its own holds nothing', j(decideReportLines(after({ tickets }))), '[]');
}
{
  const overrides = [
    { id: 'o1', ticket: 'K-1', question: 'Q?', chose: 'b', was: 'a', by: 'Ben', at: '2026-11-18' },
    { id: 'o2', ticket: 'K-2', question: 'R?', chose: 'd', was: 'c', by: 'Ben', at: '2026-11-18' },
  ];
  const acts = decideReportLines(after({ overrides, overridesSeen: ['o1'] }));
  t('an override not yet listed is waiting on the person once, and recorded as listed', j(acts.map((a) => a.type)), '["report","seen","out"]');
  t('...its line', acts[0].line, 'K-2: decision overridden — "R?" is now "d" (was "c"), by Ben at 2026-11-18');
  t('...and the seen-file keeps both ids', j(acts[1]), j({ type: 'seen', file: 'overrides-reported.json', text: '["o1","o2"]\n' }));
  t('every override already listed says nothing', j(decideReportLines(after({ overrides, overridesSeen: ['o1', 'o2'] }))), '[]');
}
{
  t('a review-row clash is logged once, and recorded', j(decideReportLines(after({ reviewClash: 'X never reads clean' }))),
    j([{ type: 'out', line: 'review rows: X never reads clean' }, { type: 'seen', file: 'review-rows-reported.txt', text: 'X never reads clean' }]));
  t('the same clash again says nothing', j(decideReportLines(after({ reviewClash: 'X never reads clean', reviewSeen: 'X never reads clean' }))), '[]');
}
{
  const got = lines(decideReportLines(after({
    blocked: [{ key: 'B-1', open_questions: 2 }],
    heldBack: [{ key: 'H-1', holds: [{ file: 'pass.mjs', by: ['R-1', 'R-2'], k: 2 }] }],
    resumeRows: [
      { key: 'R-1', resume: 'pending', resume_why: 'killed by OOM', toResume: true, rebootWait: null },
      { key: 'R-2', resume: 'reboot', resume_why: 'stopped for a planned reboot', toResume: true, rebootWait: 'stopped for a planned reboot, resumed after the computer restarts' },
      { key: 'R-3', resume: 'reboot', resume_why: 'stopped', toResume: true, rebootWait: null },
      { key: 'R-4', resume: null, toResume: false, rebootWait: null },
    ],
    report: { ...emptyReport(), parked: ['P-1: q'], clears: ['c'], recovered: ['r'], inputs: ['i'], putOff: ['p'] },
    drift: ['A is 3 behind main', 'B is 1 behind main'],
  })));
  t('the waits, parks and drift, in the order the pass gives them', j(got), j([
    'BLOCKED ON ANSWERS: B-1 (2)\n  answer with: node /bin/answer.mjs <TICKET> "<answer>"',
    'held back by a collision: H-1 (pass.mjs has 2 running of its 2: R-1, R-2)',
    'waiting to resume (killed; resumed ahead of new tickets when a slot frees): R-1 (killed by OOM), R-3 (stopped)',
    'waiting for the reboot: R-2 (stopped for a planned reboot, resumed after the computer restarts)',
    'PARKED:\n  P-1: q', 'clears-when:\n  c', 'recovered:\n  r', 'park inputs:\n  i',
    'put off, so not asked again until their inputs change (the digest lists them):\n  p',
    'base drift: A is 3 behind main, B is 1 behind main',
  ]));
}
{
  const at = '2026-11-10T09:00:00.000Z';
  const was = { 'pr-head': 'aaa' };
  const register = { ok: true, entries: new Map([[entryKey({ ticket: 'P-1', question: 'Q?' }), { hash: inputsHash(was), inputs: was, by: 'Ben', at, deadline: '2036-11-10T09:00:00.000Z' }]]) };
  const reads = { 'P-1': { 'pr-head': 'bbb' }, 'P-2': was };
  const refresh = drive(decidePutOffRefresh({ putOff: [
    { key: 'P-1', question: 'Q?', inputs: was, branch: 'fix/P-1' },
    { key: 'P-2', question: 'Q?', inputs: was, branch: 'fix/P-2' },
  ] }), (a) => (a.type === 'read-inputs' ? reads[a.key] : undefined));
  t('a put-off park whose input changed gets its refreshed inputs; one unchanged does not',
    j(refresh.filter((a) => a.type === 'park-inputs')), j([{ type: 'park-inputs', key: 'P-1', question: 'Q?', inputs: { 'pr-head': 'bbb' } }]));
  t('...each park is read again and its write staged before the next park is read',
    j(refresh.map((a) => `${a.type}:${a.key}`)), '["read-inputs:P-1","park-inputs:P-1","read-inputs:P-2"]');
  t('...and a read names the park\'s inputs and branch', j(refresh[0]), j({ type: 'read-inputs', key: 'P-1', inputs: was, branch: 'fix/P-1' }));
  const acts = decideReportLines(after({ register, askedAgain: [{ key: 'P-1', question: 'Q?', now: { 'pr-head': 'bbb' } }] }));
  t('a put-off park asked again is reported, and writes nothing more', j(acts.map((a) => `${a.type}:${a.key ?? ''}`)), '["report:P-1","out:"]');
  t('...and it is listed under PARKED, saying what changed', acts[1].line, `PARKED:\n  P-1: Q? — ${lookup(register, { ticket: 'P-1', question: 'Q?', inputs: { 'pr-head': 'bbb' } }).line}`);
  t('...which is a changed line', /^Changed since Ben put it off/.test(acts[0].line.split(' — ')[1]), true);
}
t('blocked on answers: triaged tickets with questions open',
  j(blockedOf([{ key: 'A', state: 'triaged', open_questions: 1 }, { key: 'B', state: 'triaged', open_questions: 0 }, { key: 'C', state: 'parked', open_questions: 2 }, { key: 'D', state: 'triaged' }]).map((x) => x.key)), '["A"]');

// ---- groups
{
  const tickets = byKey([{ key: 'A', group: { g: 'Running', at: 'T0' } }, { key: 'B', group: { g: 'Merging', at: 'T1' } }, { key: 'C' }]);
  t('a row whose group changed records it with the one it left; one unchanged is not written',
    j(decideGroups({ tickets, at: 'T2', groups: { A: 'Merging', B: 'Merging', C: 'Queued' } })), j([
      { type: 'set', key: 'A', fields: ['group={"g":"Merging","at":"T2","from":"Running","from_at":"T0"}'] },
      { type: 'set', key: 'C', fields: ['group={"g":"Queued","at":"T2","from":null,"from_at":null}'] },
    ]));
  t('groups that could not be read are said, and nothing is written', j(decideGroups({ tickets, at: 'T2', groupsError: 'ENOENT' })),
    j([{ type: 'out', line: 'groups: not recorded this pass (ENOENT)' }]));
}

// ---- verdict
const vsnap = (tickets, fields = {}) => {
  const queue = { tickets: byKey(tickets), ...(fields.queue ?? {}) };
  return { tickets: queue.tickets, queue, report: emptyReport(), blocked: [], putOff: new Set(), parkNotes: new Map(), prStates: {},
    gatePending: false, epicPending: false, promotionPending: false, spawned: 0, slug: 'o__r', ...fields, queue };
};
// issue-1491 AC5: what waits on a slot or the next pass is listed as waiting, apart from WAITING ON YOU, and notifies nobody.
{
  const report = { ...emptyReport(), waits: ['held for the next pass, not a stall (A, B): …', 'H: waiting for a slot (held by A, B) — …'] };
  t('issue-1491 AC5 tickets held for the next pass or a slot are listed under waiting, not WAITING ON YOU', j(lines(decideReportLines(after({ report })))),
    j(['waiting, nothing for you to do:\n  held for the next pass, not a stall (A, B): …\n  H: waiting for a slot (held by A, B) — …']));
  const v = vsnap([{ key: 'R-1', state: 'running' }], { report });
  t('issue-1491 AC5 and set off no NOTIFY', j([verdictOf(v).needsYou, verdictOf(v).status, decideVerdict(v)]), j([[], 'nothing_yet', []]));
}
// DS-1181: a ticket held by the priority rule waits on the higher ticket. Its line in the waits list (which
// pass.mjs's spawn loop puts it in: test_pass_spawns_recovery.sh) is in no WAITING ON YOU, NOTIFY or decider item.
{
  const held = priorityHoldLine('LO', { key: 'HI', why: 'strict: a lower priority never starts first' }, 'strict');
  const report = { ...emptyReport(), waits: [held] };
  t('DS-1181 AC1 a priority hold is listed under waiting with nothing for you to do, not WAITING ON YOU', j(lines(decideReportLines(after({ report })))),
    j([`waiting, nothing for you to do:\n  ${held}`]));
  const v = vsnap([{ key: 'HI', state: 'triaged' }, { key: 'LO', state: 'triaged' }], { report });
  t('DS-1181 AC2 a pass whose only waits are priority holds prints no NOTIFY and is not show_person',
    j([verdictOf(v).needsYou, verdictOf(v).status, decideVerdict(v)]), j([[], 'nothing_yet', []]));
  t('DS-1181 AC3 and the decider is given no item for it', j(deciderItems(verdictOf(v), v.queue)), '[]');
}
{
  const tickets = [
    { key: 'P-1', state: 'parked', park: { question: 'Which copy?' } },
    { key: 'P-2', state: 'parked', park: { question: `${HELD_PREFIX}X` } },
    { key: 'P-3', state: 'parked', park: { question: 'put off' } },
    { key: 'P-4', state: 'parked', park: { question: 'PRODUCTION BROKEN: checkout is down' } },
    { key: 'R-1', state: 'running' },
  ];
  const s = vsnap(tickets, { putOff: new Set(['P-3']), parkNotes: new Map([['P-1', 'a note']]),
    report: { ...emptyReport(), failed: ['F-1: crashed'], waiting: ['W-1: merge it'] }, blocked: [{ key: 'B-1', open_questions: 2 }] });
  const v = verdictOf(s);
  t('waiting is the failures, WAITING ON YOU and the open questions', j(v.waiting), j(['F-1: crashed', 'W-1: merge it', 'B-1: 2 question(s) open — answer with answer.mjs B-1 "<answer>"']));
  t('parked is every park for its own reason: not a hold, nor one put off', j(v.parked), j([
    { key: 'P-1', question: 'Which copy?', note: 'a note' }, { key: 'P-4', question: 'PRODUCTION BROKEN: checkout is down' }]));
  t('a running ticket is not idle, and parks show the person', j([v.idle, v.status]), '[false,"show_person"]');
  t('the verdict names each item that needs the person, and pushes the production-broken park now', j(decideVerdict(s)), j([
    { type: 'line', line: 'NOTIFY: 5 item(s) need you — P-1, P-4, F-1, W-1, B-1' },
    { type: 'push', push: { key: 'urgent:o__r:P-4', text: 'P-4: PRODUCTION BROKEN: checkout is down' } },
  ]));
}
{
  // DS-852: a park a pass settles waits on the pass, not the person; one only the person settles does not.
  const waits = (key, clears_when) => ({ key, state: 'parked', lane: 'A', park: { question: `${key}?`, clears_when } });
  const s = vsnap([
    waits('S-1', { kind: 'run-completed', run: 44719886024 }),
    waits('S-2', { kind: 'none' }),
    waits('S-3', { kind: 'links-made', links: [{ key: 'S-3', type: 'Relates', other: 'S-9' }], pr: 12 }),
    waits('S-4', { kind: 'file-exists', path: 'a.json', root: 'state', person: true }),
    waits('S-5', { kind: 'live-read', reads: ['gateway-models'] }),
    waits('S-6', { kind: 'checks-pass', pr: 7, checks: ['tests'] }),
  ]);
  const v = verdictOf(s);
  t('DS-852 AC1 a park on a run or checks, or a live read, is not parked for the person', j(v.parked.map((p) => p.key)), j(['S-2', 'S-3', 'S-4']));
  t('DS-852 AC1, AC3, AC4 NOTIFY names a park on none or one only the person settles, never one on a run', lines(decideVerdict(s))[0], 'NOTIFY: 3 item(s) need you — S-2, S-3, S-4');
  // A clears-when still to be restated stays in `parked`: that is how the decider is asked to restate it.
  const u = vsnap([waits('U-1', { kind: 'unreadable', text: 'when the deploy looks fine', at: '2026-11-20T10:00:00Z' })]);
  t('DS-852 an unreadable clears-when stays parked, for the decider to restate', j(verdictOf(u).parked.map((p) => p.key)), j(['U-1']));
  // A park on a PR merging whose PR conflicts with its base (a park note) is the person's: it cannot merge on its own.
  const c = vsnap([waits('C-1', { kind: 'pr-merged', pr: 12 })], { parkNotes: new Map([['C-1', 'PR #12 conflicts with main']]) });
  t('DS-852 a park on a conflicting PR is parked for the person, with its note', j(verdictOf(c).parked), j([{ key: 'C-1', question: 'C-1?', note: 'PR #12 conflicts with main' }]));
  t('DS-852 without the note, a park on a PR merging is the pass\'s', j(verdictOf(vsnap([waits('C-1', { kind: 'pr-merged', pr: 12 })])).parked), '[]');
  // A production-broken park is pushed whatever it waits on.
  const pb = vsnap([{ key: 'S-7', state: 'parked', lane: 'A', park: { question: 'PRODUCTION BROKEN: checkout is down', clears_when: { kind: 'run-completed', run: 9 } } }]);
  t('DS-852 a production-broken park on a run is still pushed', j(decideVerdict(pb).filter((a) => a.type === 'push')),
    j([{ type: 'push', push: { key: 'urgent:o__r:S-7', text: 'S-7: PRODUCTION BROKEN: checkout is down' } }]));
  // An expedited ticket's park is pushed at once too, whatever it asks; one not expedited is not.
  const ex = vsnap([{ key: 'X-1', state: 'parked', lane: 'A', expedited: true, park: { question: 'which copy?' } },
    { key: 'N-1', state: 'parked', lane: 'A', park: { question: 'which copy?' } }]);
  t('DS-209 AC4 an expedited ticket\'s park is pushed at once, and a plain one is left for the digest', j(decideVerdict(ex).filter((a) => a.type === 'push')),
    j([{ type: 'push', push: { key: 'urgent:o__r:X-1', text: 'X-1 (expedited): which copy?' } }]));
  // Only once the park is the person's: one a pass settles waits, unless a note makes it theirs.
  const exRun = { key: 'X-2', state: 'parked', lane: 'A', expedited: true, park: { question: 'X-2?', clears_when: { kind: 'checks-pass', pr: 12 } } };
  t('DS-209 AC4 an expedited park a pass settles (checks passing) is not pushed', j(decideVerdict(vsnap([exRun])).filter((a) => a.type === 'push')), '[]');
  t('DS-209 AC4 it is pushed once a note makes it the person\'s', j(decideVerdict(vsnap([exRun], { parkNotes: new Map([['X-2', 'PR #12 was closed unmerged']]) })).filter((a) => a.type === 'push')),
    j([{ type: 'push', push: { key: 'urgent:o__r:X-2', text: 'X-2 (expedited): X-2?' } }]));
  // DS-1861: a park that is another person's step is not the person's: no NOTIFY names it and none is pushed.
  const their = (tickets, more = {}) => vsnap(tickets, { theirs: new Set(['P-1']), ...more });
  const [p1, p2] = ['P-1', 'P-2'].map((key) => ({ key, state: 'parked', lane: 'A', expedited: true, park: { question: `${key}?` } }));
  t('DS-1861 AC2 another person\'s park is not parked for the person, and shows them nothing', j([verdictOf(their([p1])).parked, verdictOf(their([p1])).needsYou, verdictOf(their([p1])).status === 'show_person']), '[[],[],false]');
  t('DS-1861 AC2 beside one of the person\'s, only theirs is named and pushed', j(decideVerdict(their([p1, p2])).map((a) => a.line ?? a.push.key)), j(['NOTIFY: 1 item(s) need you — P-2', 'urgent:o__r:P-2']));
  const restate = verdictOf(their([waits('P-1', { kind: 'unreadable', text: 'when the deploy looks fine', at: '2026-11-20T10:00:00Z' })]));
  t('DS-1861 one whose clears-when is to be restated stays for the decider, marked, and is not the person\'s', j([restate.parked, restate.needsYou]), j([[{ key: 'P-1', question: 'P-1?', theirs: true }], []]));
  // An idle batch whose only park waits on a run is not finished.
  const idleRun = vsnap([waits('S-1', { kind: 'run-completed', run: 44719886024 }), { key: 'D-1', state: 'done', result: { pr: 5 } }], { prStates: { 5: 'MERGED' } });
  t('DS-852 AC1 an idle batch waiting on a run is idle', verdictOf(idleRun).idle, true);
  t('DS-852 AC1 its NOTIFY line names no ticket and does not call the batch finished', j(lines(decideVerdict(idleRun))),
    j(['NOTIFY: nothing needs you — 1 park(s) wait on a condition a pass checks, and are requeued once it holds']));
}
{
  // A park a pass checks is the person's once it waits on an answer, or has waited past §3b's limit.
  const NOW = Date.parse('2026-11-29T12:00:00Z');
  const ago = (h) => new Date(NOW - h * 3600e3).toISOString();
  const waits = (key, clears_when, since) => ({ key, state: 'parked', lane: 'A', park: { question: `${key}?`, clears_when, since } });
  const sv = waits('SV-2295', { kind: 'file-exists', path: 'answers/SV-2295.txt', root: 'state' }, ago(2));
  const notes = new Map([['SV-2295', 'a note']]);
  t('DS-1095 AC1 a park on a file under answers/, with a note, is listed as waiting on the person',
    j(verdictOf(vsnap([sv], { parkNotes: notes, now: NOW })).parked), j([{ key: 'SV-2295', question: 'SV-2295?', note: 'a note' }]));
  t('DS-1095 AC1 ...and without one', j(verdictOf(vsnap([sv], { now: NOW })).needsYou), j(['SV-2295']));
  const svOld = waits('SV-2295', sv.park.clears_when, ago(30));
  t('DS-1095 AC2 an answer-file park past 24 h carries the ageing marker too',
    j(verdictOf(vsnap([svOld], { parkNotes: notes, now: NOW })).parked), j([{ key: 'SV-2295', question: 'SV-2295?', note: 'a note', ageing: 'parked 30 h, still waiting on file $DESK_STATE/answers/SV-2295.txt exists' }]));
  const file = { kind: 'file-exists', path: 'fixtures/A-1/out.txt', root: 'state' };
  const old = [waits('A-1', file, ago(30)), waits('A-2', { kind: 'ticket-done', ticket: 'X-9' }, ago(25)),
    waits('A-3', { kind: 'pr-merged', pr: 12 }, ago(72)), waits('A-4', { kind: 'run-completed', run: 9 }, ago(72)),
    waits('A-5', { kind: 'checks-pass', pr: 7, checks: ['tests'] }, ago(72))];
  const v = verdictOf(vsnap(old, { parkNotes: new Map([['A-1', 'a note']]), now: NOW }));
  t('DS-1095 AC2 a park on neither a PR nor a CI run, older than 24 h, is listed with an ageing marker whatever its note', j(v.parked), j([
    { key: 'A-1', question: 'A-1?', note: 'a note', ageing: 'parked 30 h, still waiting on file $DESK_STATE/fixtures/A-1/out.txt exists' },
    { key: 'A-2', question: 'A-2?', ageing: 'parked 25 h, still waiting on X-9 done' }]));
  t('DS-1095 AC2 its NOTIFY names it', lines(decideVerdict(vsnap(old, { now: NOW })))[0], 'NOTIFY: 2 item(s) need you — A-1, A-2');
  t('DS-1095 AC3 the same park younger than 24 h is hidden as today',
    j(verdictOf(vsnap([waits('A-1', file, ago(23)), waits('A-2', { kind: 'ticket-done', ticket: 'X-9' }, ago(1))], { now: NOW })).parked), '[]');
  t('DS-1095 a park with no time it parked is not aged', j(verdictOf(vsnap([waits('A-1', file, undefined)], { now: NOW })).parked), '[]');
  t('DS-1095 §3b sets the limit', j(verdictOf(vsnap([waits('A-1', file, ago(3))], { now: NOW, clearsWhenMaxMs: hoursMs('2', 24) })).parked.map((p) => p.key)), j(['A-1']));
  t('DS-1095 the row unset, or one that does not read, is its default', j([hoursMs(null, 24), hoursMs('TODO', 24), hoursMs('0', 24), hoursMs(' 1.5 ', 24)]), j([24 * 3600e3, 24 * 3600e3, 0, 1.5 * 3600e3]));
  // What the digest, needs-you and desk-q leave to a pass (leftToPass) stops at the same limit.
  const day = 24 * 3600e3;
  t('DS-1095 AC2 the digest, needs-you and desk-q no longer leave a park a pass checks to it past the limit',
    j(old.map((x) => [x.key, agedPark(x, day, NOW), leftToPass(x, day, NOW)])),
    j([['A-1', true, false], ['A-2', true, false], ['A-3', false, true], ['A-4', false, true], ['A-5', false, true]]));
  t('DS-1095 AC3 under the limit they still do', j(leftToPass(waits('A-1', file, ago(23)), day, NOW)), 'true');
}
{
  const done = vsnap([{ key: 'D-1', state: 'done', result: { pr: 5 } }], { prStates: { 5: 'MERGED' } });
  t('every done ticket merged is idle', j([verdictOf(done).idle, verdictOf(done).status]), '[true,"idle"]');
  t('...and says the batch is finished', j(lines(decideVerdict(done))), j(['NOTIFY: the batch is finished — nothing left to run']));
  t('a promotion still to come is not idle', verdictOf({ ...done, promotionPending: true }).idle, false);
  t('DS-550 a preview database still to delete is not idle, so its pass keeps running', verdictOf({ ...done, previewDbPending: true }).idle, false);
  t('DS-1603 AC2 an upload fault is not idle, so a later pass runs to clear it', verdictOf({ ...done, uploadFaultPending: true }).idle, false);
  t('a done ticket whose PR is still open is not idle', verdictOf(vsnap([{ key: 'D-1', state: 'done', result: { pr: 5 } }], { prStates: { 5: 'OPEN' } })).idle, false);
  const quiet = vsnap([{ key: 'R-1', state: 'running' }]);
  t('nothing waiting and nothing spawned is nothing yet', verdictOf(quiet).status, 'nothing_yet');
  t('a spawn with nothing waiting goes on', verdictOf({ ...quiet, spawned: 1 }).status, 'go_on');
  t('with nothing to say, there is no NOTIFY line', j(decideVerdict(quiet)), '[]');
}
{
  const s = { push: [{ text: 'digest' }, { text: 'urgent' }], out: ['a', 'b'], footer: ['health', 'pace'], idle: false };
  t('the output: each push, the list of changes, the footer, then the table\'s place', j(decideVerdictLines(s)), j([
    { type: 'line', line: 'PUSH: digest' }, { type: 'line', line: 'PUSH: urgent' }, { type: 'line', line: 'a\nb' },
    { type: 'line', line: 'health' }, { type: 'line', line: 'pace' }, { type: 'line', line: '' }, { type: 'table' },
  ]));
  t('an empty list of changes says so', lines(decideVerdictLines({ ...s, push: [], out: [] }))[0], 'no change this pass');
  const queue = { tickets: byKey([{ key: 'A', state: 'done', out_of_scope: ['x.js', 'y.js'], resumes: 1 }, { key: 'B', state: 'done', out_of_scope: [] }]) };
  const idle = lines(decideVerdictLines({ ...s, push: [], idle: true, queue, costTable: 'COST' }));
  t('an idle batch adds IDLE, the scope totals, the resumes and the cost', j(idle.slice(-4)), j([
    '\nIDLE — every ticket is done, parked, or failed, none is held waiting on a merge, and every done ticket\'s PR is merged or closed (or it finished with no PR). Nothing left to spawn or merge.',
    'scope: 1 of 2 checked ticket(s) changed files outside their triaged scope, 2 file(s) in all (report only)',
    'resumed after a kill: A 1 time(s) (done)', 'COST']));
}
{
  const free = { spawned: 0, eligible: 2, held: null, baseHold: false, baseLag: null, lowMemory: false, availGB: 9, minAvailGB: 6,
    lockHold: null, machine: { room: 1, line: 'm' }, repoUnlocked: false, repoLine: 'r', repo: { room: 1, line: 'R' }, concurrency: 2,
    bins: { queue: '/b/queue.mjs', pass: '/b/pass.mjs' } };
  // The pass record's held, as pass.mjs writes it.
  const heldWhyOf = (s) => heldText(holdOf(s));
  const lock = lockHeldLine({ gate: lockGate([lockQueue({ waiting: 1, slots: 1, factor: 2 })]), held: ['A'], running: 1, concurrency: 2 });
  t('a spawn, or nothing eligible, holds nothing', j([heldWhyOf({ ...free, spawned: 1 }), heldWhyOf({ ...free, eligible: 0 })]), '[null,null]');
  t('the first hold that applied names why', j([
    heldWhyOf({ ...free, held: 'usage' }), heldWhyOf({ ...free, baseHold: true, baseLag: '30 behind' }), heldWhyOf({ ...free, lowMemory: true, availGB: 3.21 }),
    heldWhyOf({ ...free, lockHold: lock.hold }), heldWhyOf({ ...free, machine: { room: 0, line: 'm 9/9' } }),
    heldWhyOf({ ...free, repoUnlocked: true }), heldWhyOf({ ...free, repo: { room: 0, line: 'R 3/3' } }), heldWhyOf({ ...free, concurrency: 0 }), heldWhyOf(free),
  ]), j(['usage', 'the batch base sync holds every spawn: 30 behind', 'memory: 3.2G available, under the 6G spawn gate', lock.line,
    'the machine budget: m 9/9', 'the repo\'s shared cap: r', 'the repo\'s shared cap: R 3/3', 'the batch\'s worker count is 0', null]));
  t('a harm signal is named rather than avail', heldWhyOf({ ...free, lowMemory: true, harmWhy: 'memory harm: OOM-KILL within the last 10m (…)' }), 'memory harm: OOM-KILL within the last 10m (…)');

  // DS-1047: the hold behind each of those words, as the pass record keeps it.
  const harm = 'memory harm: OOM-KILL within the last 10m (…)';
  const back = ['C'];
  const causes = [
    { ...free, held: 'the maintenance window holds every spawn' }, { ...free, held: '7-day usage ahead of pace holds every spawn' },
    { ...free, held: 'the batch budget holds every spawn' }, { ...free, held: 'a failing health check (gh) holds every spawn' },
    { ...free, held: 'config §3b "Usage pacing" holds every spawn' }, { ...free, held: harm, harmWhy: harm },
    { ...free, baseHold: true }, { ...free, harmWhy: harm }, { ...free, lowMemory: true, availGB: 3.21 }, { ...free, lockHold: lock.hold },
    { ...free, machine: { room: 0, line: 'm 9/9' } }, { ...free, repoUnlocked: true }, { ...free, repo: { room: 0, line: 'R 3/3' } },
    { ...free, concurrency: 0 }, { ...free, eligible: 0, heldBack: back },
  ].map(holdOf);
  t('DS-1047 AC2 each hold names its cause and what it holds', j(causes.map((h) => `${h.cause} ${h.scope}`)), j([
    'maintenance machine', 'usage machine', 'budget batch', 'health repo', 'config repo', 'harm machine', 'base batch', 'harm machine', 'memory machine',
    'test-lock machine', 'machine machine', 'repo-cap repo', 'repo-cap repo', 'concurrency batch', 'collision batch']));
  t('DS-1047 AC4 the held string is the hold\'s words', j(causes.slice(0, -1).map(heldText)), j([
    'the maintenance window holds every spawn', '7-day usage ahead of pace holds every spawn', 'the batch budget holds every spawn',
    'a failing health check (gh) holds every spawn', 'config §3b "Usage pacing" holds every spawn', harm, 'the batch base sync holds every spawn', harm,
    'memory: 3.2G available, under the 6G spawn gate', lock.line, 'the machine budget: m 9/9', 'the repo\'s shared cap: r', 'the repo\'s shared cap: R 3/3',
    'the batch\'s worker count is 0']));
  t('DS-1047 AC2 AC4 a collision holds the pass only when nothing is eligible, naming its tickets, and its held stays null as before',
    j([causes.at(-1).tickets, heldText(causes.at(-1)), holdOf({ ...free, heldBack: back })]), j([['C'], null, null]));
  t('DS-1047 AC3 a hold the person can clear names the exact command', j([
    holdOf({ ...free, held: 'the batch budget holds every spawn' }).action, holdOf({ ...free, held: 'config §3 autopilot-workers is "ask"' }).action,
    holdOf({ ...free, held: 'config §3b "Worker models" holds every spawn' }).action, holdOf({ ...free, concurrency: 0 }).action,
  ]), j([
    { text: 'lift the batch budget (or set budget_usd to a higher figure in its place)', cmd: 'node /b/queue.mjs set-batch budget_usd=none' },
    { text: 'confirm the batch with the user, then run passes with AUTOPILOT_USER_APPROVED=1', cmd: 'AUTOPILOT_USER_APPROVED=1 node /b/pass.mjs' },
    { text: 'fix the config row with /desk-setup', cmd: '/desk-setup' },
    { text: 'set the batch\'s worker count above 0', cmd: 'node /b/queue.mjs set-batch concurrency=1 concurrency_by=user' }]));
  t('DS-1047 AC3 a hold that clears by itself has no action', j(causes.filter((h) => !['budget', 'config', 'concurrency'].includes(h.cause)).map((h) => h.action).filter(Boolean)), '[]');
}
// DS-1047 AC1, AC4 and AC5: the 2026-11-26 test-lock hold (8 runs waiting on 3 slots, factor 2), as the
// structured hold and as the string the pass wrote that day.
{
  const held = [
    { pid: 11, cwd: '/w/studia-web-worktrees/AA-267', args: 'pnpm vitest run --maxWorkers=2', seconds: 1500, repo: 'studia-web', expectedS: 900 },
    { pid: 12, cwd: '/w/studia-web-worktrees/SV-4505', args: 'pnpm tsc --noEmit', seconds: 300, repo: 'studia-web', expectedS: null },
    { pid: 13, cwd: '/w/desk-skills-worktrees/base-feat-DS-691-desk-app', args: 'bash tests/run.sh', seconds: 4000, repo: 'desk-skills', expectedS: null },
  ];
  const q = lockQueue({ waiting: 8, slots: 3, factor: 2, held, counts: new Map([['studia-web', 5], ['desk-skills', 3]]), self: 'desk-skills' });
  const l = lockHeldLine({ gate: lockGate([q]), held: ['SV-4139', 'SV-3643'], running: 2, concurrency: 3 });
  const h = l.hold;
  t('AC1 a test-lock hold holds the machine, with no action', j([h.cause, h.scope, h.action, h.tickets]), j(['test-lock', 'machine', null, ['SV-4139', 'SV-3643']]));
  t('AC1 its numbers are the runs waiting, the slots and the hold factor', j([h.numbers.waiting, h.numbers.slots, h.numbers.factor]), '[8,3,2]');
  t('AC1 AC5 each holder has its repo, where, command, hold and usual hold (null with no history)', j(h.holders), j([
    { repo: 'studia-web', where: '/w/studia-web-worktrees/AA-267', cmd: 'pnpm vitest run --maxWorkers=2', heldS: 1500, expectedS: 900 },
    { repo: 'studia-web', where: '/w/studia-web-worktrees/SV-4505', cmd: 'pnpm tsc --noEmit', heldS: 300, expectedS: null },
    { repo: 'desk-skills', where: '/w/desk-skills-worktrees/base-feat-DS-691-desk-app', cmd: 'bash tests/run.sh', heldS: 4000, expectedS: null }]));
  const that = 'test lock queue: 8 run(s) waiting on its 3 slot(s), at or over the hold at 3 x 2 = 6; runs by repo: studia-web 5, desk-skills 3; '
    + 'this repo\'s share ceil(6 / 2) = 3, 3 its own; held by /w/studia-web-worktrees/AA-267: pnpm vitest run --maxWorkers=2, held 25m; '
    + '/w/studia-web-worktrees/SV-4505: pnpm tsc --noEmit, held 5m; /w/desk-skills-worktrees/base-feat-DS-691-desk-app: bash tests/run.sh, held 1h 6m: '
    + 'holding new workers and resumes into Stage 4 (SV-4139, SV-3643), past the 0 this pass had room for';
  t('AC4 its held string is the one the pass wrote that day, built from the hold', heldText(h), that);
  t('AC4 and the report\'s line is the same', j([l.stall, l.line]), j([true, that]));
  t('AC4 the hold survives the pass record\'s JSON and gives the same words', heldText(JSON.parse(j(h))), that);
}
// #1480: the tickets the lock-queue gate held read as a stall only while a run waits on a queue.
{
  const q = (lock, waiting) => lockQueue({ waiting, slots: 1, factor: 2, lock });
  const gate = (...queues) => ({ ...queues[0], room: 1, queues });
  const sl = (x) => j(x && { stall: x.stall, line: x.line });
  t('#1480 nothing held, no line', lockHeldLine({ gate: gate(q('test', 3)), held: [], running: 2, concurrency: 3 }), null);
  t('#1480 AC2 with live waiters the stall names the lock queue and its live count', sl(lockHeldLine({ gate: gate(q('light', 1), q('test', 0)), held: ['A', 'B'], running: 2, concurrency: 3 })),
    j({ stall: true, line: 'light lock queue: 1 run(s) waiting on its 1 slot(s), under the hold at 1 x 2 = 2; whose runs they are is unknown (working directories could not be read): holding new workers and resumes into Stage 4 (A, B), past the 1 this pass had room for' }));
  t('#1480 with no run waiting on any lock, the hold is no stall: it names this pass\'s own starts and the workers against the cap', sl(lockHeldLine({ gate: gate(q('light', 0), q('test', 0)), held: ['A'], running: 2, concurrency: 5 })),
    j({ stall: false, line: 'held for the next pass, not a stall (A): no run is waiting on the lock, and this pass already let through as many suite-bound sessions as one pass may; 2 worker(s) running against the batch\'s cap of 5' }));
}

// AC4: each decision returns its actions without starting a process, calling git, gh or Jira, or
// writing anything, the queue included.
{
  const { out, threw, calls } = withNoIo(() => {
    const tickets = byKey([{ key: 'A', state: 'running', worktree: '/wt/A' }, { key: 'P', state: 'parked', park: { question: 'Q?' } }]);
    return [
      decideDrift({ tickets, branch: 'main', behind: { A: '2' } }),
      decideReportOpening(opening({ registry: registry(false, 'x'), report: { ...emptyReport(), spawned: ['A'] } })),
      drive(decidePutOffRefresh({ putOff: [{ key: 'P', question: 'Q?', inputs: { 'pr-head': 'a' }, branch: 'fix/P' }] }), () => ({ 'pr-head': 'b' })),
      decideReportLines(after({ overrides: [{ id: 'o', ticket: 'A', question: 'q', chose: 'b', was: 'a', by: 'x', at: 'y' }], reviewClash: 'c' })),
      decideGroups({ tickets, at: 'T', groups: { A: 'Running' } }),
      decideVerdict(vsnap(Object.values(tickets))),
      decideVerdictLines({ push: [], out: ['a'], footer: [], idle: true, queue: { tickets }, costTable: null }),
    ];
  });
  t('AC4 each decision returns its actions', j(out?.map((acts) => acts.length)), '[1,2,2,5,1,1,5]');
  t('AC4 and starts no process and writes no file on the way', j([threw, calls]), '[null,[]]');
}

// ---- a crash's verdict
{
  const crash = 'pass.mjs crashed: desk: config §4 "Evidence workflow" mixes none with other items';
  const r = { ...emptyReport(), spawned: ['C-1 port=3201 model=default', 'C-2 port=3202 model=default'], parked: ['C-3: needs a fixture'] };
  const got = crashVerdict(crash, r);
  t('DS-843 AC1 a crash after spawning says so under the message and names each ticket it spawned', got.message,
    `${crash}\nbefore it stopped, this pass spawned:\n  C-1 port=3201 model=default\n  C-2 port=3202 model=default\nbefore it stopped, this pass parked:\n  C-3: needs a fixture`);
  t('DS-843 AC2 the JSON fields list the spawned tickets under a top-level `spawned`, and parks apart from the decider\'s `parked`', j(got.fields),
    j({ spawned: ['C-1 port=3201 model=default', 'C-2 port=3202 model=default'], parked_this_pass: ['C-3: needs a fixture'] }));
  t('DS-843 AC3 a crash before anything was done is the message alone, with no fields', j(crashVerdict(crash, emptyReport())), j({ message: crash, fields: {} }));
  t('DS-843 AC3 and so is one before the report exists', j(crashVerdict(crash, null)), j({ message: crash, fields: {} }));
}

// ---- DS-899 AC4: a merge an older caller recorded with no PR is reported, once per ticket
{
  const merge = (pr) => ({ by: null, pr, head_sha: null, base: null, at: '2026-11-21T09:00:00.000Z' });
  t('DS-899 AC4 one merge with its PR missing is one line naming it',
    mergeGapLine([{ key: 'A', merge: merge(null) }, { key: 'B', merge: merge(12) }, { key: 'C' }]),
    'merges: 1 recorded with the PR missing (A): queue.mjs merged was run with no --pr, so the merge names no PR');
  t('DS-899 AC4 no such merge, no line', mergeGapLine([{ key: 'B', merge: merge(12) }, { key: 'C', merged_at: '2026-11-21T09:00:00.000Z' }]), null);
  const kept = [{ key: 'A', merge: merge(null) }, { key: 'B', merge: merge(12) }];
  t('DS-899 AC4 the pass records the merge it named', j(mergeGaps(kept)), j(['A@2026-11-21T09:00:00.000Z']));
  t('DS-899 AC4 a later pass, the ticket still live, does not name it again', mergeGapLine(kept, mergeGaps(kept)), null);
  t('DS-899 AC4 but names a later merge of it with its PR missing',
    mergeGapLine([{ key: 'A', merge: { ...merge(null), at: '2026-11-22T09:00:00.000Z' } }], mergeGaps(kept)),
    'merges: 1 recorded with the PR missing (A): queue.mjs merged was run with no --pr, so the merge names no PR');
}

// ---- NOTIFY counts held roots, and a pass with eligible work says why it is idle
{
  const held = (key, by) => ({ key, state: 'parked', park: { question: `${HELD_PREFIX}: behind ${by}` }, held_by: by });
  const s = vsnap([
    { key: 'R-1', state: 'parked', park: { question: 'Which copy?' } },
    held('H-1', 'R-1'), held('H-2', 'R-1'), held('H-3', 'H-2'),
    { key: 'Q-1', state: 'parked', park: { question: 'Which price?' } },
  ]);
  t('DS-1132 AC1 three tickets held behind one root count as one root holding three', lines(decideVerdict(s))[0],
    'NOTIFY: 2 item(s) need you, holding 3 ticket(s) — R-1 (holding 3), Q-1');
  t('DS-1132 AC1 heldRoots names each root once, with the held tickets behind it',
    j(heldRoots(s.queue, ['R-1', 'Q-1', 'R-1']).map((r) => [r.key, [...r.behind].sort()])), j([['R-1', ['H-1', 'H-2', 'H-3']], ['Q-1', []]]));
}
{
  const base = { spawned: 0, unspawned: ['A', 'B', 'C', 'D', 'E', 'F'], hold: null, priority: { A: 'Z' }, archive: ['B'], lockQueue: ['C'],
    said: ['D: WORKTREE IN USE — pushing, so no worker was spawned'], slotted: ['E'], running: 2, concurrency: 2 };
  const claudeHold = { cause: 'usage', scope: 'batch', numbers: null, holders: [], tickets: [], action: null, detail: "Claude's weekly limit holds every spawn" };
  t("DS-1855 Claude's hold alone is the reason", whyIdle({ ...base, hold: claudeHold, usage: true }).line, `why idle: 6 eligible ticket(s) spawned nothing — ${claudeHold.detail}`);
  t("DS-1855 AC3 the vendor refusal takes priority over Claude hold", whyIdle({ ...base, hold: claudeHold,
    usage: true, login: { why: "Go preflight refused at its usage limit", keys: ["A"] } }).line,
    "why idle: 6 eligible ticket(s) spawned nothing — the usage limit was met this pass: Go preflight refused at its usage limit");
  const goRefused = { why: 'new work waits for #4 Go, whose preflight was refused at its usage limit', keys: ['A'] };
  t('DS-1855 AC3 a start Go refused with no Claude limit met names Go for every ticket the loop left', j(whyIdle({ ...base, login: { ...goRefused, stopped: true } })),
    j({ line: `why idle: 6 eligible ticket(s) spawned nothing — the usage limit was met this pass: ${goRefused.why}`, unexplained: [] }));
  t('DS-1855 AC3 and names it over Claude\'s hold', whyIdle({ ...base, hold: claudeHold, login: { ...goRefused, stopped: true } }).line.endsWith(goRefused.why), true);
  t('DS-1855 a login that refused only some tickets leaves the others their own reasons', whyIdle({ ...base, login: { why: goRefused.why, keys: ['F'], stopped: false } }).line.includes(`F: no login could start a new session: ${goRefused.why}`), true);
  const w = whyIdle(base);
  t('DS-1132 AC2 eligible work and no spawn: the why-idle line names each ticket\'s reason', w.line,
    'why idle: 6 eligible ticket(s) spawned nothing — A: behind Z by priority; B: waiting for the person to archive its cloud PR\'s session; ' +
    'C: held by the test lock queue; D: its own line above says why; E: every slot is taken: 2 worker(s) running against the batch\'s cap of 2; F: no reason recorded');
  t('DS-1132 AC3 a held ticket with no recorded reason is returned to be logged', j(w.unexplained), j(['F']));
  const f = unexplainedFinding(w.unexplained);
  t('DS-1132 AC3 its desk finding reads as a DESK_FINDING does, and is the same for the same tickets',
    j([parseFinding(j(f)).ok, findingEntry({ finding: f, source: 'pass' }).id === findingEntry({ finding: unexplainedFinding(['F']), source: 'pass', at: 'later' }).id]), '[true,true]');
  const memory = holdOf({ spawned: 0, eligible: 1, lowMemory: true, availGB: 2, minAvailGB: 4, machine: { room: 1 }, repo: { room: 1 }, concurrency: 2 });
  t('DS-1132 AC2 a hold on every spawn is the reason, said in its own words', whyIdle({ ...base, hold: memory }).line,
    'why idle: 6 eligible ticket(s) spawned nothing — memory: 2.0G available, under the 4G spawn gate');
  const capped = holdOf({ spawned: 0, eligible: 1, machine: { room: 0, line: 'machine budget: 1 of the machine\'s 1 worker(s) running across every repo: the machine is at its cap, so nothing starts this pass' }, repo: { room: 1 }, concurrency: 2 });
  t('DS-1647 AC1 a machine cap set by hand is named with its override note after the hold', whyIdle({ ...base, hold: capped, handCap: { value: '1 / 1', why: 'override: set by hand with desk-env machine set' } }).line,
    'why idle: 6 eligible ticket(s) spawned nothing — the machine budget: machine budget: 1 of the machine\'s 1 worker(s) running across every repo: the machine is at its cap, so nothing starts this pass; the machine\'s worker cap (autopilot-concurrency) is 1 / 1, set by hand: "override: set by hand with desk-env machine set"');
  t('DS-1647 a machine hold names the tickets the spawn loop refused a local slot, each once, and no other hold does',
    j([holdOf({ spawned: 0, eligible: 2, machine: { room: 0, line: 'm' }, slotted: ['A', 'B', 'A'], repo: { room: 1 }, concurrency: 2 }).tickets, capped.tickets, holdOf({ spawned: 0, eligible: 1, machine: { room: 1 }, repo: { room: 0, line: 'r' }, slotted: ['A'], concurrency: 2 }).tickets]), j([['A', 'B'], [], []]));
  t('DS-1647 AC2 with no cap set by hand the line is as it was', whyIdle({ ...base, hold: capped, handCap: null }).line,
    'why idle: 6 eligible ticket(s) spawned nothing — the machine budget: machine budget: 1 of the machine\'s 1 worker(s) running across every repo: the machine is at its cap, so nothing starts this pass');
  t('DS-1856 idle reporting names the model cap', whyIdle({ ...base, usage: { type: 'seven_day_opus' } }).line.includes('the Opus weekly limit was met this pass'), true);
  t('DS-1132 AC2 so is the usage limit met mid-pass', j(whyIdle({ ...base, usage: true })), j({ line: 'why idle: 6 eligible ticket(s) spawned nothing — the usage limit was met this pass', unexplained: [] }));
  t('a spawn loop stopped at the pass\'s soft deadline is the reason, so no ticket is logged as unexplained', j(whyIdle({ ...base, soft: true })),
    j({ line: 'why idle: 6 eligible ticket(s) spawned nothing — the pass was past its soft deadline, so it started none; the next pass does', unexplained: [] }));
  t('DS-1132 AC2 no login to start on is the reason for the tickets it stopped, and only those',
    j(whyIdle({ ...base, unspawned: ['C', 'F', 'K'], login: { why: 'this repo\'s subscription is signed out', keys: ['F'] } })),
    j({ line: 'why idle: 3 eligible ticket(s) spawned nothing — C: held by the test lock queue; F: no login could start a new session: this repo\'s subscription is signed out; K: no reason recorded', unexplained: ['K'] }));
  const lock = { cause: 'test-lock', scope: 'batch', numbers: { stall: false, running: 2, concurrency: 2 }, holders: [], tickets: ['C'], action: null };
  t('DS-1132 AC3 a test-lock hold names only its own tickets, so another with no reason is still found',
    j(whyIdle({ ...base, hold: lock }).unexplained), j(['F']));
  t('DS-1132 AC2 a ticket held on a file\'s budget, or with its own STALLED line, has its reason',
    whyIdle({ ...base, unspawned: ['G', 'H', 'I'], collisions: ['G'], said: ['H: read-only repo could not be refreshed'], cloud: ['I'] }).line,
    'why idle: 3 eligible ticket(s) spawned nothing — G: held on a file\'s budget beside a running ticket; H: its own line above says why; ' +
    'I: placed in the cloud, where no session could start this pass');
  t('DS-1132 AC2 slots spent on starts that did not come up are not called taken',
    whyIdle({ ...base, unspawned: ['E'], slotsStarted: false, running: 0, concurrency: 1 }).line,
    'why idle: 1 eligible ticket(s) spawned nothing — E: this pass\'s start slots went to starts that did not come up: 0 worker(s) running against the batch\'s cap of 1');
  t('DS-1950 a ticket the spawn loop passed over has its reason, its own line and any other reason first',
    j(whyIdle({ ...base, unspawned: ['D', 'E', 'F'], passedOver: { D: 'x', E: 'y', F: 'its fix try ended with no worker' } })),
    j({ line: 'why idle: 3 eligible ticket(s) spawned nothing — D: its own line above says why; E: every slot is taken: 2 worker(s) running against the batch\'s cap of 2; ' +
      'F: passed over this pass, as its fix try ended with no worker, and the next pass looks again', unexplained: [] }));
  const outage = { since: '2026-12-26T09:00:00.000Z', error: 'EIO: i/o error, read', held: { A: null }, ask: null };
  const outageWhy = 'why idle: 6 eligible ticket(s) spawned nothing — claude cannot start on this computer since 2026-12-26T09:00:00.000Z (EIO: i/o error, read), an environment outage, so no worker starts until a probe start succeeds';
  t('DS-1965 AC1 an environment outage is the reason for every ticket left, none unexplained', j(whyIdle({ ...base, outage })), j({ line: outageWhy, unexplained: [] }));
  t('DS-1965 AC1 ahead of any other reason the whole pass had', whyIdle({ ...base, outage, hold: capped, handCap: { value: '1 / 1', why: 'x' }, usage: true, soft: true, login: { why: 'y', keys: ['A'], stopped: true } }).line, outageWhy);
  const turnedBack = { E: 'its queue write was refused, so no worker was started: locked', F: 'not started in the cloud, since x, so it waits to start on this computer', Z: 'not eligible' };
  t('DS-1965 a start turned back is its ticket\'s reason, ahead of any other', j(whyIdle({ ...base, unspawned: ['D', 'E', 'F'], turnedBack })),
    j({ line: `why idle: 3 eligible ticket(s) spawned nothing — D: its own line above says why; E: ${turnedBack.E}; F: ${turnedBack.F}`, unexplained: [] }));
  t('DS-1965 and is named after a reason the whole pass had', whyIdle({ ...base, soft: true, turnedBack }).line,
    `why idle: 6 eligible ticket(s) spawned nothing — the pass was past its soft deadline, so it started none; the next pass does; E: ${turnedBack.E}; F: ${turnedBack.F}`);
  t('DS-1965 a ticket behind the start whose limit ended the loop has that as its reason, any other first', j(whyIdle({ ...base, unspawned: ['D', 'F'], limitStop: 'D' })),
    j({ line: 'why idle: 2 eligible ticket(s) spawned nothing — D: its own line above says why; F: the usage limit was met this pass: starts stopped at D, refused at its limit, before this one was reached', unexplained: [] }));
  t('DS-1132 a pass that spawned, or left nothing eligible unstarted, has no why-idle line', j([whyIdle({ ...base, spawned: 1 }), whyIdle({ ...base, unspawned: [] })]), '[null,null]');
}

// ---- DS-1157: a PR held for a person by a merge hold, green at the head the driver recorded, is pushed once per head
{
  const hold = 'merge hold: apply the migration first — db/**, 1 file(s), e.g. db/up.sql';
  const tickets = {
    'H-1': { key: 'H-1', state: 'done', merge_blocked: hold, hold_green: { pr: 41, head: 'a1b2c3d4e5f60718', at: '2026-12-01T10:00:00Z' } },
    'H-2': { key: 'H-2', state: 'done', merge_blocked: hold },
    'H-3': { key: 'H-3', state: 'done', merge_blocked: 'review feedback: 1 unresolved thread', hold_green: { pr: 43, head: 'ffff' } },
    'base-red-main-20261201120000': { key: 'base-red-main-20261201120000', state: 'done', merge_blocked: hold, hold_green: { pr: 44, head: 'beefbeefbeef' } },
  };
  const isRepair = (k) => k.startsWith('base-red-main-');
  const pushes = heldGreenPushes({ tickets }, 'acme__w', isRepair);
  t('DS-1157 AC4 a held PR green at its recorded head is one push, keyed on that head', j(pushes[0]),
    j({ key: 'hold:acme__w:H-1:a1b2c3d4e5f60718', text: `H-1: PR #41 is green at a1b2c3d4e and waits on you to merge it, under its ${hold}` }));
  t('DS-1157 AC4 a held PR with no green head, or a green record under no merge hold, is not pushed', j(pushes.map((p) => p.key.split(':')[2])), j(['H-1', 'base-red-main-20261201120000']));
  t('DS-1157 AC4 a new head is a new key, so it is pushed again once', heldGreenPushes({ tickets: { 'H-1': { ...tickets['H-1'], hold_green: { pr: 41, head: '9999' } } } }, 'acme__w')[0].key, 'hold:acme__w:H-1:9999');
  t('DS-1157 AC4 a held PR the person already merged or closed is not pushed', j(heldGreenPushes({ tickets: {
    a: { ...tickets['H-1'], key: 'a', merged_at: '2026-12-01T11:00:00Z' },
    b: { ...tickets['H-1'], key: 'b', pr_status: { pr: 41, state: 'MERGED' } },
    c: { ...tickets['H-1'], key: 'c', pr_status: { pr: 41, state: 'CLOSED' } },
    d: { ...tickets['H-1'], key: 'd', merged_at: '2026-12-01T11:00:00Z', merge: { pr: 41 } },
    e: { ...tickets['H-1'], key: 'e', merged_at: '2026-12-01T11:00:00Z', merged_pr: [{ pr: 41, url: null }], result: { pr: 41 } } } }, 'acme__w')), '[]');
  // merged_at keeps a ticket's first merge through a rework: the reworked ticket's next PR, held and
  // green, is its own and is pushed.
  t('DS-1157 AC4 a reworked ticket whose first PR merged is pushed for its next held green PR', j(heldGreenPushes({ tickets: {
    r: { ...tickets['H-1'], key: 'r', merged_at: '2026-12-01T11:00:00Z', merge: { pr: 39 }, merged_pr: [{ pr: 39, url: null }], result: { pr: 41 }, pr_status: { pr: 39, state: 'MERGED' } } } }, 'acme__w').map((p) => p.key)), j(['hold:acme__w:r:a1b2c3d4e5f60718']));
  const epic = { pr: 70, merge_blocked: hold, hold_green: { pr: 70, head: 'e1e1e1e1e1e1' } };
  t('DS-1157 AC4 the epic PR held for a person and green is one push for its head', j(heldGreenPushes({ tickets: {}, promotion: epic }, 'acme__w')),
    j([{ key: 'hold:acme__w:epic:e1e1e1e1e1e1', text: `The epic PR: PR #70 is green at e1e1e1e1e and waits on you to merge it, under its ${hold}` }]));
  t('DS-1157 AC4 an epic PR already merged (merged_at), a promotion PR in merged, or a record for an earlier PR, is not pushed',
    j([{ ...epic, merged_at: '2026-12-01T11:00:00Z' }, { ...epic, merged: [{ pr: 70 }] }, { ...epic, pr: 71 }].flatMap((promotion) => heldGreenPushes({ tickets: {}, promotion }, 'acme__w'))), '[]');
  const carriedHold = 'merge hold: its children carried §4 Merge holds into feat/epic';
  t('DS-1157 AC4 an epic PR held by its children\'s carried holds, with no note of its own, is pushed under that hold',
    heldGreenPushes({ tickets: {}, promotion: { pr: 70, hold_green: { pr: 70, head: 'e1e1e1e1e1e1', hold: carriedHold } } }, 'acme__w')[0]?.text,
    `The epic PR: PR #70 is green at e1e1e1e1e and waits on you to merge it, under its ${carriedHold}`);
  const tl = { ticketless_hold_green: { 80: { pr: 80, head: 'abababababab', hold }, 81: { pr: 81, head: 'cdcdcdcd', hold } }, ticketless_prs: [{ pr: 80 }] };
  t('DS-1157 AC4 a desk PR no ticket owns, held and green, is one push while it is still open', j(heldGreenPushes({ tickets: {}, ...tl }, 'acme__w')),
    j([{ key: 'hold:acme__w:pr-80:abababababab', text: `A desk PR no ticket owns: PR #80 is green at ababababa and waits on you to merge it, under its ${hold}` }]));
  t('DS-1157 AC4 a Dependabot PR held and green is one push, named as one; a record the driver dropped (null) is not',
    j(heldGreenPushes({ tickets: {}, dependabot_hold_green: { 90: { pr: 90, head: '0123456789ab', hold }, 91: null } }, 'acme__w')),
    j([{ key: 'hold:acme__w:dependabot-90:0123456789ab', text: `A Dependabot PR: PR #90 is green at 012345678 and waits on you to merge it, under its ${hold}` }]));
  t('DS-1157 AC5 a red-main repair held for a person is one urgent push', j(pushes[1]),
    j({ key: 'urgent-hold:acme__w:base-red-main-20261201120000:beefbeefbeef', text: `URGENT: base-red-main-20261201120000: PR #44 is green at beefbeefb and waits on you to merge it, under its ${hold}. It repairs the red base, so nothing else merges until it does` }));
  const red = heldGreenPushes({ tickets: { 'H-1': { ...tickets['H-1'], hold_green: { ...tickets['H-1'].hold_green, green: false } } } }, 'acme__w');
  t('DS-1157 AC4 a record the driver marked not green keeps its head\'s key, as one never sent', j(red.map((p) => [p.key, p.keep])),
    j([['hold:acme__w:H-1:a1b2c3d4e5f60718', true]]));
  // A clean review Codex has not read merges nothing, so its PR is not pushed as one to merge until Codex has.
  const unread = { 'H-1': { ...tickets['H-1'], result: { pr: 41 }, pr_status: { pr: 41, state: 'OPEN', unseated: 'its clean review ran with no Codex seat' } } };
  t('a held PR whose clean review Codex has not read is kept, not pushed', heldGreenPushes({ tickets: unread }, 'acme__w')[0].keep, true);
  const seatEpic = (head) => heldGreenPushes({ tickets: {}, promotion: { ...epic, seat_try: { pr: 70, head, why: 'no Codex seat' } } }, 'acme__w')[0].keep ?? false;
  t('nor is the epic PR, at the head it was read at', j([seatEpic('e1e1e1e1e1e1'), seatEpic('f2')]), '[true,false]');
  t('a PR no ticket owns gives the merge command that refuses then', heldGreenPushes({ tickets: {}, ...tl }, 'acme__w', undefined, undefined, 'acme/w')[0].text.endsWith('. Merge it with node ~/.claude/desk/bin/gate.mjs may-arm 80 --merge --repo acme/w && gh pr merge 80 --repo acme/w --match-head-commit abababababab'), true);
  t('and so does the push of a batch\'s own PR, or a ticket\'s', [heldGreenPushes({ tickets: {}, promotion: epic }, 'acme__w', undefined, undefined, 'acme/w')[0], heldGreenPushes({ tickets }, 'acme__w', isRepair, undefined, 'acme/w')[0]].map((p) => p.text.split('. Merge it with ')[1]).join(' | '),
    'node ~/.claude/desk/bin/gate.mjs may-arm 70 --merge --repo acme/w && gh pr merge 70 --repo acme/w --merge --match-head-commit e1e1e1e1e1e1 | node ~/.claude/desk/bin/gate.mjs may-arm 41 --merge --repo acme/w && gh pr merge 41 --repo acme/w --match-head-commit a1b2c3d4e5f60718');
  t('and so does the line on a promotion PR under its children\'s holds', decideReportLines(after({ tickets: { H: { key: 'H', state: 'done', result: { pr: 9 }, merged_at: '2026-11-18T10:00:00Z', promotion_hold: 'x' } }, base: 'feat/x', repo: 'o/r', promotion: { pr: 40 } }))[0].line.includes('; merge it pinned to its head (node ~/.claude/desk/bin/gate.mjs may-arm 40 --merge --repo o/r && gh pr merge 40 '), true);
  t('DS-1157 AC4 a kept push is not shown as pushed', j(decideVerdictLines({ push: [...red, pushes[0]], out: [], footer: [], idle: false, queue: { tickets: {} } })
    .filter((a) => a.type === 'line' && String(a.line).startsWith('PUSH: ')).length), '1');
  const vp = verdictPushes([...red, pushes[0]]);
  t('DS-1157 AC4 the JSON verdict\'s push lists only what may be sent, so a reader that knows only push never sends a kept one',
    j(vp.push.map((p) => [p.key, p.keep ?? null])), j([[pushes[0].key, null]]));
  t('DS-1157 AC4 a kept push\'s key is listed under push_keep alone', j(vp.push_keep), j(['hold:acme__w:H-1:a1b2c3d4e5f60718']));
  const vs = vsnap(Object.values(tickets), { slug: 'acme__w', isRepair });
  t('DS-1157 decideVerdict pushes them', j(decideVerdict(vs).filter((a) => a.type === 'push').map((a) => a.push.key)),
    j(['hold:acme__w:H-1:a1b2c3d4e5f60718', 'urgent-hold:acme__w:base-red-main-20261201120000:beefbeefbeef']));

  // DS-1861: a held green PR waiting on someone else is not pushed: an approval of the person's own PR, a
  // ticket assigned to another person, or a hold needing credentials the person lacks.
  const root = scratch('desk-held-owner-');
  process.env.DESK_CONFIG_ROOT = root;
  mkdirSync(join(root, 'repos', 'acme__w'), { recursive: true });
  const config = (reviewer) => writeFileSync(join(root, 'repos', 'acme__w', 'config.md'), `## 1. Who you are\n\n| Field | Value |\n|---|---|\n| Jira display name | \`Avery Dev\` |\n| GitHub handle | \`acme-dev\` |\n\n## 4. Stack\n\n| Field | Value |\n|---|---|\n| Code reviewer | \`${reviewer}\` |\n`);
  config('Avery Dev (@acme-dev), Chris Anthony (@mousedown)');
  const approve = 'merge hold: a code owner must approve it — db/**';
  const heldOn = (author, note, approvals = []) => ({ ...tickets['H-1'], merge_blocked: note, pr_status: { pr: 41, state: 'OPEN', isDraft: false, author, approvals } });
  const heldWait = (rec) => (x) => SO.heldWait('acme__w', { ...x, rec });
  const sent = (ticket, rec = null) => decideVerdict(vsnap([ticket], { slug: 'acme__w', heldWait: heldWait(rec) })).filter((a) => a.type === 'push').length;
  t('DS-1861 AC1 a green PR held for an approval is pushed on another\'s PR, not on the person\'s own until someone has approved it',
    j([sent(heldOn('someone-else', approve)), sent(heldOn('acme-dev', approve)), sent(heldOn('acme-dev', approve, ['mousedown']))]), '[1,0,1]');
  t('DS-1861 AC1 their own PR held for a step that is not an approval is still pushed', sent(heldOn('acme-dev', hold)), 1);
  t('DS-1861 AC2 a held PR on a ticket assigned to someone else is not pushed, and one on the person\'s is', j([sent(heldOn('acme-dev', hold), { assignee: 'Chris Anthony' }), sent(heldOn('acme-dev', hold), { assignee: 'Avery Dev' })]), '[0,1]');
  const free = (note, more = {}) => heldGreenPushes({ tickets: {}, ticketless_hold_green: { 80: { pr: 80, head: 'abababababab', hold: note } }, ticketless_prs: [{ pr: 80, ...more }] }, 'acme__w', undefined, heldWait(null)).map((p) => p.text);
  t('DS-1861 AC1 the person\'s PR no ticket owns, held for an approval, is not pushed once a review is asked for', j(free(approve, { waiting_on: ['mousedown'] })), '[]');
  t('DS-1861 AC1 and before that it is pushed as asking the reviewers, never as theirs to approve', free(approve)[0],
    `A desk PR no ticket owns: PR #80 is green at ababababa and waits on its approval, which you cannot give, as your account opened it: ask Chris Anthony to review it, then merge it, under its ${approve}`);
  const batch = (author, note, more = {}) => ({ tickets: {}, promotion: { ...epic, merge_blocked: note, review: { pr: 70, state: 'OPEN', draft: false, head: 'e1', author, approvals: [] }, ...more } });
  const epicPush = (q) => heldGreenPushes(q, 'acme__w', undefined, heldWait(null)).map((p) => p.text);
  t('DS-1861 AC1 the epic PR the person opened, held for an approval, is pushed as asking the reviewers until they are asked, then not at all',
    j([epicPush(batch('acme-dev', approve)), epicPush(batch('acme-dev', approve, { approval_asked: { pr: 70, to: ['mousedown'] } }))]),
    j([[`The epic PR: PR #70 is green at e1e1e1e1e and waits on its approval, which you cannot give, as your account opened it: ask Chris Anthony to review it, then merge it, under its ${approve}`], []]));
  t('DS-1861 AC1 one another account opened, or held for another step, is still the person\'s to merge', j([batch('other', approve), batch('acme-dev', hold)].map((q) => epicPush(q)[0].includes('waits on you to merge it'))), '[true,true]');
  // The line in the report, from batchPrStep's own answer: a draft nobody will be asked about stays the person's.
  const reported = (draft, asked) => {
    const q = batch('acme-dev', approve, asked ? { approval_asked: { pr: 70, to: ['mousedown'] } } : {});
    q.promotion.review.draft = draft;
    q.tickets = { A: { key: 'A', merged_at: '2026-12-02T00:00:00Z', promotion_hold: 'a code owner must approve it — `db/**`' } };
    delete q.promotion.merge_blocked;
    const out = decideReportLines(after({ tickets: q.tickets, base: 'feat/x', promotion: q.promotion, approval: SO.batchPrStep('acme__w', q) })).filter((a) => a.type === 'out').map((a) => a.line);
    return [out.some((l) => l.startsWith('WAITING ON YOU:') && l.includes('ask Chris Anthony to review it')), out.some((l) => l.startsWith('waiting, nothing for you to do:'))];
  };
  t('DS-1861 AC1 the epic PR\'s hold is under WAITING ON YOU, saying whom to ask, until its review is requested, a draft too', j([reported(true, false), reported(false, false), reported(true, true)]), '[[true,false],[true,false],[false,true]]');
  config('you');
  t('DS-1861 AC1 or as naming a reviewer where config names no other', free(approve)[0].includes('name another reviewer in config §4 Code reviewer with /desk-setup and ask them, then merge it'), true);
  t('DS-1861 one held for another step is pushed as before', free(hold)[0].includes('waits on you to merge it, under its'), true);
}

const { passHoldOn } = await import('../desk/bin/promise-holds.mjs');
t('DS-1855 a vendor refusal remains a usage hold for promise tracking', passHoldOn(whyIdle({ spawned: 0, unspawned: ['DS-1'], usage: true, login: { why: 'new work waits for Go at its 7-day limit' } }).line, 'DS-1'), 'a usage limit');
{
  const holds = (s, key = 'DS-1') => passHoldOn(whyIdle({ spawned: 0, unspawned: ['DS-1', 'DS-2'], ...s }).line, key);
  const limit = { 'DS-1': 'the usage limit was met this pass: its preflight was refused at x on its own login spare, which it waits for' };
  t('DS-1965 promise tracking reads an outage as a hold', holds({ outage: { since: 'x', error: 'EIO' } }), 'an environment outage');
  t('DS-1965 and another login\'s limit, on its ticket alone', j([holds({ turnedBack: limit }), holds({ turnedBack: limit }, 'DS-2')]), j(['a usage limit', null]));
  t('DS-1965 and a ticket behind the start a limit stopped', holds({ limitStop: 'DS-1' }, 'DS-2'), 'a usage limit');
  t('DS-1965 a ticket\'s own reason that is no hold leaves it the whole pass\'s', holds({ usage: true, turnedBack: { 'DS-1': 'its queue write was refused, so no worker was started: x' } }), 'a usage limit');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
