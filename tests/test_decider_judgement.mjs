// suite: decider gets judgement items only, and its settles are counted apart from code settles
// layer: L1
// covers: desk/bin/decider.mjs desk/bin/digest.mjs
// Under config §3b "Decider: judgement items only", what presort would give a session is sorted by its
// cause class: one a code step settles once its preconditions hold is left to it at `on`, one in the
// judgement list goes to the session, one in neither goes too and is logged as unclassified. The
// decider log and the decision log give the check-in digest's weekly settle counts per repo. The
// session's settings are no wider. Scratch directories only.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deciderItems, presort, judgementSort, judgementMode, judgementCause, CODE_SETTLES, JUDGEMENT_CAUSES,
  readDeciderLog, logDecider, repeatRows, stateChanged, sessionRow, settleCounts, settleLines, deciderSettings,
} from '../desk/bin/decider.mjs';
import { UNREADABLE } from '../desk/bin/clears-when.mjs';
import { ruleModes, settleModes, ranId, retryTimerLine, isRetryTimerLine } from '../desk/bin/reconcile-modes.mjs';
import { checkin, DEFAULT_TIMES } from '../desk/bin/digest.mjs';
import { scratch } from './scratch.mjs';

process.env.TZ = 'Europe/London';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');

const ON = ruleModes((id) => (id === 'auto-reconcile' ? 'on' : null));
const SHADOW = ruleModes((id) => (id === 'auto-reconcile' ? 'shadow' : null));
const ids = (xs) => xs.map((x) => (x.item ?? x).ticket).join(',');

// ---- the fixtures: one item per list ------------------------------------------------------------
const tickets = {
  // code: a hold whose every blocker has merged its current work (reconcile-landed-hold)
  H1: { key: 'H1', state: 'parked', lane: 'A', held_by: ['B1'], park: { question: 'held by orchestrator: waiting for B1 to merge', since: '2026-12-01T00:00:00Z' } },
  B1: { key: 'B1', state: 'done', merged_at: '2026-12-01T01:00:00Z' },
  // code: an unreadable clears-when naming one other ticket (reconcile-typed-clears)
  T1: { key: 'T1', state: 'parked', lane: 'A', park: { question: 'Can I go on once DS-7 lands?', since: '2026-12-01T00:30:00Z', clears_when: { kind: UNREADABLE, text: 'once DS-7 lands' } } },
  // code: a failure the pass says reconcile requeues on its timer (reconcile-retry)
  F1: { key: 'F1', state: 'failed', lane: 'A', failed: { why: 'tests fail in tests/test_x.sh', at: '2026-12-01T02:00:00Z' } },
  // neither: a failure the pass gives its own FAILED line, so reconcile holds no requeue for it
  F2: { key: 'F2', state: 'failed', lane: 'A', failed: { why: 'worktree HEAD unreadable', at: '2026-12-01T02:00:00Z' } },
  // judgement: its retries spent, raised to the person
  F3: { key: 'F3', state: 'failed', lane: 'A', failed: { why: 'tests fail in tests/test_x.sh', at: '2026-12-01T02:00:00Z' } },
  // judgement: an acceptance-criteria change, a scope conflict, a product question
  P1: { key: 'P1', state: 'parked', lane: 'A', park: { question: 'AC2 asks for every route, but the comment narrows it to two: which acceptance criterion holds?', since: '2026-12-01T03:00:00Z' } },
  P2: { key: 'P2', state: 'parked', lane: 'B', park: { question: 'This is out of scope for the ticket: it changes the importer too. Split it?', since: '2026-12-01T03:00:00Z' } },
  P3: { key: 'P3', state: 'parked', lane: 'A', park: { question: 'Which product copy for the empty state: "No items" (recommended) or "Nothing here"?', since: '2026-12-01T03:00:00Z' } },
  // neither list
  U1: { key: 'U1', state: 'parked', lane: 'A', park: { question: 'The worker stopped at Stage 5 with a note: see the log', since: '2026-12-01T04:00:00Z' } },
};
const v = {
  parked: ['H1', 'T1', 'P1', 'P2', 'P3', 'U1'].map((k) => ({ key: k, question: tickets[k].park.question })),
  waiting: [
    retryTimerLine('F1', 'tests fail in tests/test_x.sh', '2026-12-01T02:15:00.000Z'),
    'F2: FAILED (worktree HEAD unreadable) — requeue it (queue.mjs requeue F2), finish it by hand, or drop it',
    'F3: FAILED 3 times (application defect) at head abc123456: tests fail in tests/test_x.sh — requeue it (queue.mjs requeue F3), finish it by hand, or drop it',
  ],
};
const items = deciderItems(v, { tickets });
const { ask } = presort(items);
t('every fixture reaches presort\'s ask', ids(ask), 'H1,T1,P1,P2,P3,U1,F1,F2,F3');
const ctx = { tickets, modes: ON, pattern: 'DS-[0-9]+' };
t('the timer line reads as one', `${isRetryTimerLine(v.waiting[0], 'F1')} ${isRetryTimerLine(v.waiting[1], 'F2')} ${isRetryTimerLine(v.waiting[0], 'F2')}`, 'true false false');

// ---- the row ----
t('unset is shadow', judgementMode(undefined), 'shadow');
t('an unknown value is shadow', judgementMode('maybe'), 'shadow');
t('on and off read as written, in any case', `${judgementMode(' ON ')} ${judgementMode('off')}`, 'on off');

// ---- AC1: a cause class with a code rule whose preconditions hold is not sent ----
const on = judgementSort(ask, 'on', ctx);
t('AC1 at on, the landed hold, the wait on one ticket and the failure on its timer are left to code', ids(on.code), 'H1,T1,F1');
t('AC1 each names its rule', on.code.map((x) => x.rule).join(','), 'reconcile-landed-hold,reconcile-typed-clears,reconcile-retry');
t('AC1 at on, none of them goes to the session', ids(on.ask), 'P1,P2,P3,U1,F2,F3');
const shadow = judgementSort(ask, 'shadow', ctx);
t('at shadow, each still goes to the session, sorted as one it would leave', `${ids(shadow.ask)} | ${ids(shadow.code)}`, 'H1,T1,P1,P2,P3,U1,F1,F2,F3 | H1,T1,F1');
const off = judgementSort(ask, 'off', ctx);
t('at off nothing is sorted', `${ids(off.ask)} | ${off.code.length + off.unclassified.length}`, 'H1,T1,P1,P2,P3,U1,F1,F2,F3 | 0');
t('AC1 a rule whose row is not on has no precondition holding', ids(judgementSort(ask, 'on', { ...ctx, modes: SHADOW }).code), '');
const leftOut = (tk, c = ctx) => judgementSort(ask, 'on', c).code.some((x) => x.item.ticket === tk);
t('AC1 a hold with a blocker not merged is not left to code', leftOut('H1', { ...ctx, tickets: { ...tickets, B1: { key: 'B1', state: 'running' } } }), false);
t('AC1 a hold a session claims is not left to code, as reconcile never releases it',
  leftOut('H1', { ...ctx, tickets: { ...tickets, H1: { ...tickets.H1, park: { ...tickets.H1.park, claim: { session: 's1' } } } } }), false);
t('AC1 a wait naming two tickets is not left to code',
  leftOut('T1', { ...ctx, tickets: { ...tickets, T1: { ...tickets.T1, park: { ...tickets.T1.park, clears_when: { kind: UNREADABLE, text: 'once DS-7 and DS-8 land' } } } } }), false);
t('AC1 a wait on one ticket is not left to code with no ticket pattern', leftOut('T1', { ...ctx, pattern: null }), false);
t('AC1 a failure with the pass\'s own FAILED line (no requeue held) is not left to code', leftOut('F2'), false);
t('AC1 the timer line of a ticket no longer failed is not left to code', leftOut('F1', { ...ctx, tickets: { ...tickets, F1: { ...tickets.F1, state: 'queued' } } }), false);
// The settle verb takes landed holds over where its row is not off (reconcile-modes.mjs landedRule).
const withVerb = (m) => ({ ...ctx, modes: { ...ON, ...settleModes((id) => (id === 'settle-release-landed' ? m : null)) } });
t('AC1 the settle verb at on leaves the landed hold to code', leftOut('H1', withVerb('on')), true);
t('AC1 the settle verb at shadow keeps the hold from code, as the reconcile rule no longer releases it', leftOut('H1', withVerb('shadow')), false);
t('AC1 the settle verb at on runs whatever the master row says', leftOut('H1', { ...withVerb('on'), modes: { ...SHADOW, 'settle-release-landed': 'on' } }), true);
const ranH1 = (was) => ({ [ranId('settle-release-landed', 'H1', 'B1')]: { at: '2026-11-30T00:00:00Z', key: 'H1', was } });
t('AC1 a hold put back after the settle verb released it is not left to code',
  leftOut('H1', { ...withVerb('on'), tickets: { ...tickets, H1: { ...tickets.H1, updated_at: '2026-12-01T00:00:00Z' } }, ran: ranH1('2026-11-30T00:00:00Z') }), false);
t('AC1 a release whose queue write was lost (ticket unchanged since) is still left to code',
  leftOut('H1', { ...withVerb('on'), tickets: { ...tickets, H1: { ...tickets.H1, updated_at: '2026-11-30T00:00:00Z' } }, ran: ranH1('2026-11-30T00:00:00Z') }), true);
t('the three code rules are listed', CODE_SETTLES.map((r) => r.rule).join(','), 'reconcile-landed-hold,reconcile-typed-clears,reconcile-retry');

// ---- AC2: the judgement list goes to the decider ----
t('AC2 every judgement fixture goes to the session with its cause, and none as unclassified',
  ['P1', 'P2', 'P3', 'F3'].map((k) => `${k}=${on.ask.some((i) => i.ticket === k) && !on.unclassified.some((i) => i.ticket === k) ? judgementCause(items.find((i) => i.ticket === k)) : 'missing'}`).join(' | '),
  'P1=acceptance-criteria change | P2=scope conflict | P3=product question | F3=failure unexplained after timed retries');
t('AC2 the list is the ticket\'s four', JUDGEMENT_CAUSES.length, 4);
t('AC2 a review gap needs-you quotes is read too', judgementCause({ text: 'G: DRAFT — PR #4 stays draft (gaps=1)', gapText: 'PERSON\'S CALL · AC1 — narrower than asked' }), 'acceptance-criteria change');

// ---- AC3: neither list goes to the decider, logged as unclassified ----
t('AC3 an item in neither list goes to the session as unclassified', `${on.ask.some((i) => i.ticket === 'U1')} ${ids(on.unclassified)}`, 'true U1,F2');
t('AC3 at shadow too', ids(shadow.unclassified), 'U1,F2');

// ---- the decider log ----
const root = scratch('decider-judgement-');
const state = join(root, 'state', 'acme__a');
mkdirSync(state, { recursive: true });
t('no log reads as none', readDeciderLog(state).length, 0);
const rep = { key: 'R1', state: 'parked', lane: 'A', prev_park: { question: 'Which acceptance criterion holds: AC2 at tests/a.mjs or tests/b.mjs?', round: 1 },
  park: { question: 'Which acceptance criterion holds, AC2 at tests/a.mjs or tests/b.mjs?', since: '2026-12-02T00:00:00Z' } };
const repItems = deciderItems({ parked: [{ key: 'R1', question: rep.park.question }] }, { tickets: { R1: rep } });
const now = new Date('2026-12-02T01:00:00Z');
logDecider(state, repeatRows(state, repItems, now));
logDecider(state, repeatRows(state, repItems, now));
t('a repeat park is logged once however many passes list it', readDeciderLog(state).filter((r) => r.kind === 'repeat').length, 1);
appendFileSync(join(state, 'decider.jsonl'), '{"torn\n');
t('a torn line is skipped', readDeciderLog(state).length, 1);

// stateChanged and sessionRow: of two items settled, one ticket moved on and one did not.
const before = { tickets: { P1: tickets.P1, P2: tickets.P2 } };
const moved = { tickets: { P1: { ...tickets.P1, state: 'queued', park: null }, P2: tickets.P2 } };
const p1 = items.find((i) => i.ticket === 'P1');
const p2 = items.find((i) => i.ticket === 'P2');
t('a requeued park changed state', stateChanged(p1, moved), true);
t('a park left as it was did not', stateChanged(p2, moved), false);
t('a park given a clears-when changed', stateChanged(p2, { tickets: { P2: { ...tickets.P2, park: { ...tickets.P2.park, clears_when: { kind: 'ticket-done', ticket: 'X-1' } } } } }), true);
t('an unread queue says no change', stateChanged(p1, {}), false);
t('a dropped ticket changed', stateChanged(p1, { tickets: {} }), true);
const w = deciderItems({ waiting: ['P2: CYCLE — a wait line on a parked ticket'] }, before)[0];
t('a wait line on a park left as it was did not change', stateChanged(w, before), false);
t('a wait line on a park since requeued changed', stateChanged(w, { tickets: { P2: { ...tickets.P2, state: 'queued', park: null } } }), true);
const rec = { id: 'd1', items: [p1, p2] };
const row1 = sessionRow(rec, { settled: [{ item: p1, did: 'requeued' }, { item: p2, did: 'requeued' }], handed: [], cost: 0.12 }, moved, now);
t('a session row counts what it settled and what changed', j([row1.items, row1.settled, row1.changed, row1.cost]), j([2, 2, 1, 0.12]));
const row0 = sessionRow(rec, { settled: [{ item: p2, did: 'requeued' }], handed: [], cost: 0.1 }, before, now);
t('a session that changed nothing', row0.changed, 0);
t('a session the usage limit refused settled nothing', j(sessionRow(rec, { kept: rec.items, cost: null }, moved, now)), j({ at: now.toISOString(), kind: 'session', id: 'd1', items: 2, settled: 0, changed: 0, cost: null, kept: true }));

// ---- AC4: the weekly counts, per repo on the digest ----
const at = (d, hm) => new Date(`${d}T${hm}:00`);
const MON = at('2026-11-30', '08:00');
const ago = (days) => new Date(MON.getTime() - days * 86_400_000).toISOString();
const log = [
  { kind: 'session', at: ago(1), changed: 2 }, { kind: 'session', at: ago(2), changed: 0 }, { kind: 'session', at: ago(3), changed: 0 },
  { kind: 'session', at: ago(9), changed: 1 },
  { kind: 'repeat', at: ago(1), ticket: 'R1' }, { kind: 'unclassified', at: ago(1) },
];
const decisions = [{ source: 'reconcile', at: ago(1) }, { source: 'reconcile', at: ago(4) }, { source: 'decider', at: ago(1) }, { source: 'reconcile', at: ago(10) }];
const week = settleCounts(log, decisions, Date.parse(ago(7)), MON.getTime());
t('AC4 the week\'s counts, each apart', j(week), j({ code: 2, deciderChanged: 2, noChange: 2, sessions: 3, repeats: 1 }));
const lines = settleLines({ now: week, before: settleCounts(log, decisions, Date.parse(ago(14)), Date.parse(ago(7))) });
t('AC4 as lines against the week before', lines.join('\n'), [
  '- code settles: 2 (week before 1, +1)',
  '- decider settles with a state change: 2 (week before 1, +1)',
  '- decider sessions with no state change: 2 (week before 0, +2)',
  '- repeat parks: 1 (week before 0, +1)',
  '- decider sessions: 3 (week before 1, +2)',
].join('\n'));
const zero = settleCounts([], [], 0, 1);
t('two empty weeks give no lines', settleLines({ now: zero, before: zero }).length, 0);

// The digest: Monday's first page carries each repo's counts on its standing batch, a named batch's
// rows included, and a later page that week does not.
process.env.DESK_CONFIG_ROOT = join(root, 'cfg');
const qA = join(root, 'q', 'acme__a', 'queue.json');
const named = join(state, 'batches', 'feat');
mkdirSync(dirname(qA), { recursive: true });
mkdirSync(named, { recursive: true });
writeFileSync(qA, j({ batch: 'b', tickets: {} }));
writeFileSync(join(state, 'decider.jsonl'), `${log.slice(0, 4).map(j).join('\n')}\n`);
writeFileSync(join(named, 'decider.jsonl'), `${j({ kind: 'repeat', at: ago(2), ticket: 'R9', since: 'x' })}\n`);
writeFileSync(join(state, 'decisions.jsonl'), `${decisions.map((d, n) => j({ id: `d${n}`, ticket: 'X', question: 'q', options: ['a', 'b'], chose: 'a', category: 'tracker', ...d })).join('\n')}\n`);
const dir = join(root, 'digest');
const list = [{ slug: 'acme__a', batch: null, state, queue: qA }, { slug: 'acme__a', batch: 'feat', state: named, queue: qA }];
const run = (when) => checkin({ times: DEFAULT_TIMES, now: when, dir, list, bin: BIN, self: 'acme__a', promote: () => null, checkJira: () => null });
const page = readFileSync((await run(at('2026-11-30', '08:01'))).page, 'utf8');
t('AC4 Monday\'s digest carries the repo\'s settle counts', page.includes([
  '### Settles: this week against the week before', '',
  '- code settles: 2 (week before 1, +1)',
  '- decider settles with a state change: 2 (week before 1, +1)',
  '- decider sessions with no state change: 2 (week before 0, +2)',
  '- repeat parks: 1 (week before 0, +1)',
].join('\n')), true);
t('AC4 once per repo, not per batch', page.split('### Settles:').length - 1, 1);
t('a later slot the same week leaves it out', readFileSync((await run(at('2026-11-30', '17:01'))).page, 'utf8').includes('### Settles:'), false);

// ---- AC5: the session's allowed commands are no wider than at this ticket's start ----
const AT_START = {
  null: ['Bash(node /b/queue.mjs requeue:*)', 'Bash(node /b/needs-you.mjs move:*)', 'Bash(node /b/queue.mjs clears-when:*)', 'Bash(node /b/queue.mjs render)',
    'Bash(desk-jira get:*)', 'Bash(gh pr view:*)', 'Read(//s/**)', 'Grep(//s/**)', 'Glob(//s/**)'],
  yes: ['Bash(node /b/queue.mjs requeue:*)', 'Bash(node /b/needs-you.mjs move:*)', 'Bash(node /b/queue.mjs clears-when:*)', 'Bash(node /b/queue.mjs render)',
    'Bash(node /b/answer.mjs --taken:*)', 'Bash(node /b/decisions.mjs log --source decider:*)',
    'Bash(desk-jira get:*)', 'Bash(gh pr view:*)', 'Read(//s/**)', 'Grep(//s/**)', 'Glob(//s/**)'],
};
for (const judgement of [null, 'yes']) {
  const p = deciderSettings({ bin: '/b', state: '/s', judgement }).permissions;
  t(`AC5 judgement ${judgement}: the allow list is the one at this ticket's start`, j(p.allow), j(AT_START[String(judgement)]));
  t(`AC5 judgement ${judgement}: the deny list is unchanged`, j(p.deny), j(['Edit', 'Write', 'WebFetch', 'WebSearch', 'Agent']));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
