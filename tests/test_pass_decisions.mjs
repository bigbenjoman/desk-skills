// suite: pass decisions (one record per pass: each candidate, whether it started, and the one reason it did not)
// layer: L1
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { appendPassDecisions, decisionLog, decisionsPath, holdCode, launchKind, launchOutcome, notingEnd, passRecord, REASONS, scrub, verdictRow, whyCode, HOLD_CHARS } from '../desk/bin/pass-decisions.mjs';
import { PACE_HELD } from '../desk/bin/pass/eligibility.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const root = scratch('desk-pass-decisions-');
const AT = '2026-12-21T10:00:00.000Z';
// A fixture queue as the pass ends: the candidates, a ticket behind a dependency, one parked for the
// person, one put off to a date (neither), one done with its PR open, one merged, one merged and
// reworked with its new PR open, and one whose PR was closed unmerged.
const queue = {
  'A-1': { key: 'A-1', state: 'running', summary: 'Ship the checkout flow for ben@example.com' },
  'A-2': { key: 'A-2', state: 'failed', fix: { pr: 7, finished: false } },
  'A-3': { key: 'A-3', state: 'triaged' },
  'B-1': { key: 'B-1', state: 'parked', park: { kind: 'hold', question: 'held behind A-1' }, held_by: 'A-1' },
  'P-1': { key: 'P-1', state: 'parked', park: { kind: 'question', question: 'Which price applies, £10 or £12?' } },
  'X-1': { key: 'X-1', state: 'parked', park: { kind: 'date', question: 'put off until 2027-01-05' } },
  'D-1': { key: 'D-1', state: 'done', result: { pr: 41 } },
  'D-2': { key: 'D-2', state: 'done', result: { pr: 42 }, merged_at: AT },
  'D-3': { key: 'D-3', state: 'done', result: { pr: 44 }, merged_at: '2026-12-01T00:00:00.000Z', pr_status: { pr: 44, state: 'OPEN', at: AT } },
  'D-4': { key: 'D-4', state: 'done', result: { pr: 45 }, pr_status: { pr: 45, state: 'CLOSED', at: AT } },
};
const tickets = Object.values(queue);
const counted = { tickets };
const lineOf = (state) => readFileSync(decisionsPath(state), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// AC1: one starts, one is refused at preflight, one is held; one line appended, a row each.
const ac1 = join(root, 'ac1');
const rows = [
  { key: 'A-1', kind: launchKind({}), ...launchOutcome('spawned') },
  { key: 'A-2', kind: launchKind({ fix: true }), ...launchOutcome('preflight_failed') },
  { key: 'A-3', kind: launchKind({}), ...verdictRow({ type: 'skip', key: 'A-3', full: true }, { slots: { reason: 'machine-cap' } }) },
];
t('AC1 the record appends', appendPassDecisions(ac1, () => passRecord({ at: AT, repo: 'acme__w', batch: 'B-9', candidates: rows, ...counted })).ok, true);
const [l1] = lineOf(ac1);
t('AC1 one line for the pass', lineOf(ac1).length, 1);
t('AC1 a row per candidate with its key, launch kind, verdict and reason',
  JSON.stringify(l1.candidates), '[{"key":"A-1","kind":"new","verdict":"started","reason":"started"},{"key":"A-2","kind":"fix","verdict":"refused","reason":"preflight"},{"key":"A-3","kind":"new","verdict":"held","reason":"machine-cap"}]');
t('AC1 every reason is from the fixed list', l1.candidates.every((r) => REASONS.includes(r.reason)), true);
t('AC1 a pass that started one carries no rooms or binding', 'rooms' in l1 || 'binding' in l1, false);
t('AC1 the batch and repo are named', `${l1.repo} ${l1.batch}`, 'acme__w B-9');
t('AC1 a second pass appends a second line', (appendPassDecisions(ac1, passRecord({ at: AT, repo: 'acme__w', ...counted })), lineOf(ac1).length), 2);
// The spawn loop's other verdicts.
t('AC1 a ticket shipped outside its worker is skipped', JSON.stringify(verdictRow({ type: 'record-done' })), '{"verdict":"skipped","reason":"shipped"}');
t('AC1 a park with a question is skipped', JSON.stringify(verdictRow({ type: 'park-ask' })), '{"verdict":"skipped","reason":"question"}');
t('AC1 a failed worktree setup is refused', JSON.stringify(verdictRow({ type: 'park' })), '{"verdict":"refused","reason":"setup-failed"}');
t('AC1 a busy worktree is held on its worktree', JSON.stringify(verdictRow({ type: 'skip', why: 'its worktree is in use (a session)' })), '{"verdict":"held","reason":"worktree"}');
t('AC1 a worktree whose push waits on the preview-build slots is held on preview-build, as passes.jsonl codes it',
  JSON.stringify(verdictRow({ type: 'skip', why: 'its worktree is in use (its push waits)' }, { busy: 'slot' })), '{"verdict":"held","reason":"preview-build"}');
t('AC1 a fix try waiting on its cloud session is held on archive, as passes.jsonl codes it',
  JSON.stringify(verdictRow({ type: 'skip', why: 'its cloud session is still to be archived' })), '{"verdict":"held","reason":"archive"}');
t('AC4 a start that ends a way no code names is held as unknown with that outcome as its text',
  JSON.stringify(launchOutcome('rebuild landing waits: its worktree is on a rebuild branch not yet landed')), '{"verdict":"held","reason":"unknown","hold":"rebuild landing waits: its worktree is on a rebuild branch not yet landed"}');
t('AC4 a start\'s own text is cut to 120 characters', launchOutcome(`rebuild landing waits: ${'x'.repeat(300)}`).hold.length <= 120, true);
t('AC1 a worktree a conversation held during setup, a skip with no reason, is held on its worktree',
  JSON.stringify(verdictRow({ type: 'skip' }, { busy: 'conversation' })), '{"verdict":"held","reason":"worktree"}');
t('AC4 a skip with no reason and no held worktree stays unknown', verdictRow({ type: 'skip' }).reason, 'unknown');
t('AC1 a full cloud is cloud-slots', JSON.stringify(verdictRow({ type: 'skip', full: true, cloud: true })), '{"verdict":"held","reason":"cloud-slots"}');
t('AC1 a full local slot with no other hold is slots', JSON.stringify(verdictRow({ type: 'skip', full: true })), '{"verdict":"held","reason":"slots"}');
t('AC1 a memory share refused after the preflight is held on memory', JSON.stringify(launchOutcome('memory_held')), '{"verdict":"held","reason":"memory"}');
t('AC1 a refused spawn is refused', launchOutcome('spawn_refused').verdict, 'refused');
t('AC1 a resume or handoff that ends parked, failed, or waiting on an outage is never started',
  ['parked', 'failed', 'env_outage'].map((o) => JSON.stringify(launchOutcome(o))).join(' '), '{"verdict":"skipped","reason":"question"} {"verdict":"refused","reason":"setup-failed"} {"verdict":"held","reason":"environment"}');
t('AC1 a start that returned no outcome is unknown, never started', launchOutcome(undefined).verdict, 'held');
t('AC1 the launch kinds', [launchKind({ resume: true }), launchKind({ handoff: true }), launchKind({ fix: true }), launchKind()].join(','), 'resume,handoff,fix,new');
// Every way a local start ends is noted, and the evidence's own end still runs.
const ends = [];
const launch = notingEnd({ attempt: 'x', end: (o) => { ends.push(`end:${o}`); return true; } }, (o) => ends.push(`note:${o}`));
launch.end('preflight_failed', {});
t('AC1 a launch end notes its outcome, then ends', ends.join(','), 'note:preflight_failed,end:preflight_failed');
const thrown = notingEnd({ end: () => 'ended' }, () => { throw new Error('boom'); });
t('AC6 a note that throws does not stop the launch ending', thrown.end('spawned'), 'ended');

// AC2: eligible tickets, no start: the rooms as numbers and the binding limit's code.
const ac2 = join(root, 'ac2');
const held = [{ key: 'A-3', kind: 'new', ...verdictRow({ type: 'skip', full: true }, { slots: holdCode('memory: 3.1G available, under the 4G spawn gate') }) }];
appendPassDecisions(ac2, passRecord({ at: AT, repo: 'acme__w', candidates: held, rooms: { machine: 2, repo: 0, memory: -1 }, binding: 'repo-cap', ...counted }));
const [l2] = lineOf(ac2);
t('AC2 machine, repo and memory room as numbers, none below zero', JSON.stringify(l2.rooms), '{"machine":2,"repo":0,"memory":0}');
t('AC2 the binding limit\'s code', l2.binding, 'repo-cap');
t('AC2 the held ticket names memory', l2.candidates[0].reason, 'memory');
t('AC2 an unlimited room is null, never Infinity', JSON.stringify(passRecord({ at: AT, candidates: held, rooms: { machine: Infinity, repo: 3, memory: 1 }, binding: 'memory' }).rooms), '{"machine":null,"repo":3,"memory":1}');
t('AC2 a binding given as a hold row keeps its code', passRecord({ at: AT, candidates: held, binding: held[0] }).binding, 'memory');

// AC3: no candidates: an empty list and the counts.
const ac3 = join(root, 'ac3');
appendPassDecisions(ac3, () => passRecord({ at: AT, repo: 'acme__w', candidates: [], ...counted }));
const [l3] = lineOf(ac3);
t('AC3 a record is written with an empty candidate list', JSON.stringify(l3.candidates), '[]');
t('AC3 counts blocked on a dependency, parked for a person and waiting on an open PR', JSON.stringify(l3.counts), '{"blocked":1,"parked":1,"open_pr":2}');
t('AC3 a reworked ticket\'s new open PR counts, and a PR closed unmerged does not', passRecord({ at: AT, tickets: [queue['D-3'], queue['D-4']] }).counts.open_pr, 1);
t('AC3 a park put off to a date is neither blocked nor the person\'s', JSON.stringify(passRecord({ at: AT, tickets: [queue['X-1']] }).counts), '{"blocked":0,"parked":0,"open_pr":0}');
t('AC3 no rooms on a pass with no candidates', 'rooms' in l3, false);

// AC4: a hold the pass cannot match is unknown, with its own text cut to 120 characters.
const odd = `a brand new hold nobody has named yet ${'x'.repeat(200)}`;
const c4 = holdCode(odd);
t('AC4 an unmatched hold is unknown', c4.reason, 'unknown');
t('AC4 its text is kept, no longer than 120 characters', c4.hold.length <= HOLD_CHARS && c4.hold.startsWith('a brand new hold'), true);
const r4 = verdictRow({ type: 'skip', full: true }, { slots: c4 });
t('AC4 a full slot under an unmatched hold is unknown, never slots', r4.reason, 'unknown');
const l4 = passRecord({ at: AT, candidates: [{ key: 'A-3', kind: 'new', ...r4 }], binding: c4 });
t('AC4 the row carries the hold text', l4.candidates[0].hold.startsWith('a brand new hold'), true);
t('AC4 the binding is unknown, with the text beside it', `${l4.binding} ${l4.binding_hold.length <= HOLD_CHARS}`, 'unknown true');
t('AC4 a reason off the list is unknown, never other', passRecord({ at: AT, candidates: [{ key: 'A-3', kind: 'new', verdict: 'held', reason: 'other' }] }).candidates[0].reason, 'unknown');
t('AC4 a skip the loop gave no reason for is unknown', whyCode(undefined).reason, 'unknown');
t('AC4 the known whole-pass holds keep their codes', ['the maintenance window holds every spawn', 'the weekly usage limit holds every spawn and resume, until it lifts', PACE_HELD, 'the batch budget holds every spawn', 'a timed spawn hold holds every spawn on this computer until 12:00', 'memory harm: SWAP-HIGH']
  .map((h) => holdCode(h).reason).join(','), 'maintenance,usage,pacing,budget,spawn-hold,memory');
t('AC4 a bad pacing row is a config hold, not pacing', holdCode('config §3b "Usage pacing headroom (points)" holds every spawn').reason, 'config');

// AC5: no ticket prose, prompt text, email address or key.
const leaky = holdCode('auth for ben@example.com failed with sk-ant-api03-abcdefghijklmnop and https://user:pa55@host/x');
t('AC5 an email address in a hold is scrubbed', leaky.hold.includes('@example.com'), false);
t('AC5 a key in a hold is scrubbed', leaky.hold.includes('sk-ant'), false);
t('AC5 a URL\'s credentials are scrubbed', leaky.hold.includes('pa55'), false);
const prose = passRecord({ at: AT, candidates: [{ key: 'A-1', kind: 'new', verdict: 'started', reason: 'started', summary: queue['A-1'].summary, prompt: 'You are a worker' }], ...counted });
const text = JSON.stringify(prose);
t('AC5 a candidate row keeps only its key, kind, verdict and reason', JSON.stringify(Object.keys(prose.candidates[0])), '["key","kind","verdict","reason"]');
t('AC5 no ticket prose, prompt or park question reaches the record', /checkout|You are|price|ben@/.test(text), false);
t('AC5 scrub leaves plain words alone', scrub('the local database is not answering'), 'the local database is not answering');

// AC6: a writer that throws, or a file that cannot be appended, is said and throws nothing.
t('AC6 a build that throws is not written, and says why', JSON.stringify(appendPassDecisions(join(root, 'ac6'), () => { throw new Error('bad queue\nmore'); })), '{"ok":false,"why":"bad queue"}');
const bad = join(root, 'bad');
mkdirSync(decisionsPath(bad), { recursive: true });
t('AC6 a file that cannot be appended says why, and throws nothing', appendPassDecisions(bad, passRecord({ at: AT })).ok, false);
t('AC6 an append that throws says why', appendPassDecisions(join(root, 'ac6b'), passRecord({ at: AT }), { append: () => { throw new Error('disk full'); } }).why, 'disk full');

// The pass's own log (decisionLog): rows as the loop decides them, and the line written from them.
{
const st ={ spawnHeld: null, memory: false, maintenance: false, lock: false, rooms: { machine: 2, repo: 3, memory: 4 }, spawned: 0, running: new Set() };
const logOf = () => decisionLog({ resume: (x) => x.resume, handoff: (x) => x.handoff, started: (k) => st.running.has(k), holds: () => st, rooms: () => st.rooms, spawned: () => st.spawned });
const T = (key, more = {}) => ({ key, ...more });
const log = logOf();
const [a, b, c, d, e, f] = ['L-1', 'L-2', 'L-3', 'L-4', 'L-5', 'L-6'].map((k) => T(k));
log.verdict(a, { type: 'start' }); log.launched(a, 'spawned');
st.spawned = 2;
log.verdict(b, { type: 'skip', full: true });
t('log: a skip that stops the loop is not recorded, and says so', log.verdict(c, { type: 'skip', stop: true }), true);
log.verdict(d, { type: 'skip' }, 'conversation');
st.running.add('L-5'); log.cloud(e); log.cloud(f);
const wrote = (dir, l, more = {}) => { const out = l.write(join(root, dir), { at: AT, repo: 'acme__w', batch: null, eligible: [a, b, c, d, e, f], heldBack: [], spawnable: [a, b, c, d, e, f], tickets: [], ...more }); return [out, out.length ? null : lineOf(join(root, dir)).pop()]; };
const [none, l1] = wrote('log1', log, { loopStop: 'usage' });
t('log: a written line returns nothing to say', none.length, 0);
t('log: each candidate carries its last verdict; full slots are the machine\'s once its room is spent; one the stopped loop left is held by what stopped it; a cloud start is started only where it ran',
  l1.candidates.map((r) => `${r.key}:${r.verdict}/${r.reason}`).join(' '), 'L-1:started/started L-2:held/machine-cap L-3:held/usage L-4:held/worktree L-5:started/started L-6:held/unknown');
const idle = logOf();
st.spawned = 0; st.rooms = { machine: 2, repo: 0, memory: 4 };
const g = T('L-7', { resume: 'r' }), h = T('L-8', { fix: { pr: 1 } }), i = T('L-9');
const [, l2] = wrote('log2', idle, { eligible: [g, h], heldBack: [i], spawnable: [g] });
t('log: an idle pass names the repo\'s room as binding, a ticket kept from the loop by its text, and one a collision held back',
  JSON.stringify([l2.binding, l2.rooms, l2.candidates.map((r) => `${r.key}:${r.kind}:${r.reason}`)]), '["repo-cap",{"machine":2,"repo":0,"memory":4},["L-7:resume:unknown","L-8:fix:unknown","L-9:new:collision"]]');
st.spawnHeld = PACE_HELD;
const [, l3b] = wrote('log3', logOf(), { eligible: [g], spawnable: [g] });
t('log: a hold on every spawn is the unreached ticket\'s reason and the binding limit', `${l3b.candidates[0].reason} ${l3b.binding}`, 'pacing pacing');
mkdirSync(decisionsPath(join(root, 'log4')), { recursive: true });
t('AC6 log: a line that cannot be written is one line naming the file', /^pass decisions: this pass's record was not written to .*pass-decisions\.jsonl \(/.test(logOf().write(join(root, 'log4'), { at: AT, repo: 'acme__w', eligible: [], heldBack: [], spawnable: [], tickets: [] })[0]), true);
}

rmSync(root, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
