// suite: check-in digest (slots, one digest per slot across repos, answers and overrides)
// layer: L2
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, appendFileSync, symlinkSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkinTimes, latestSlot, checkin, answer, override, urgentParks, readDecisions, openQuestions, askAgain, doneParks, jiraTarget, jiraLine, repos, DEFAULT_TIMES, baseSyncLine, putOffList, idleLevers } from '../desk/bin/digest.mjs';
import { shownNames } from '../desk/bin/desk-env.mjs';
import { baseFailingText } from '../desk/bin/desk-q.mjs';
import { jiraSearch } from '../desk/bin/jira-search.mjs';
import { addPutOff, putOffEntry } from '../desk/bin/not-now.mjs';
import { takeBorrowLock } from '../desk/bin/borrow.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const at = (d, hm) => new Date(`${d}T${hm}:00`);   // local time, as the slots are

t('AC2 an unset row is 08:00 and 17:00', checkinTimes(null).times.join(' '), DEFAULT_TIMES.join(' '));
t('AC2 a TODO row is the default too', checkinTimes('TODO').times.join(' '), '08:00 17:00');
t('a row of times reads, sorted', checkinTimes('17:30, 07:15').times.join(' '), '07:15 17:30');
t('AC3 a row that is not HH:MM times is refused, naming the row', /config §3b "Check-in times" is "8am"/.test(checkinTimes('8am').why), true);
t('AC3 an hour past 23 is refused', checkinTimes('24:00').ok, false);
t('before the first slot of the day, the latest is yesterday\'s last', latestSlot(DEFAULT_TIMES, at('2026-10-22', '07:59')).id, '2026-10-21T17:00');
t('just past a slot, it is that slot', latestSlot(DEFAULT_TIMES, at('2026-10-22', '17:00')).id, '2026-10-22T17:00');

// Three repos: parks in two, decisions in a third.
const root = scratch('desk-digest-');
// Each repo's Jira check reads its desk config from here: none, unless a test writes one.
process.env.DESK_CONFIG_ROOT = join(root, 'cfg');
// needs-you's put-off items (checkin's putOffs) load every batch under DESK_HOME: none, never this machine's.
process.env.DESK_HOME = join(root, 'home');
const repo = (slug, tickets, decisions = []) => {
  const state = join(root, 'state', slug);
  mkdirSync(join(state, 'triage'), { recursive: true });
  const queue = join(root, 'q', slug, 'queue.json');
  mkdirSync(dirname(queue), { recursive: true });
  writeFileSync(queue, JSON.stringify({ batch: 'b', tickets }));
  if (decisions.length) writeFileSync(join(state, 'decisions.jsonl'), decisions.map((d) => `${JSON.stringify(d)}\n`).join(''));
  return { slug, state, queue };
};
const dec = (id, ticket, iso, extra = {}) => ({ id, at: iso, repo: 'acme/c', ticket, question: `Call ${id}?`, options: ['a', 'b'], chose: 'a', category: 'engineering', pr: null, ...extra });
const A = repo('acme__a', {
  'A-1': { key: 'A-1', state: 'parked', park: { question: 'which empty-state copy?' } },
  'A-2': { key: 'A-2', state: 'parked', park: { question: 'held by orchestrator: blocked by A-1' } },
});
const B = repo('acme__b', { 'B-1': { key: 'B-1', state: 'triaged', open_questions: 1 } });
writeFileSync(join(B.state, 'triage', 'B-1.json'), JSON.stringify({ unknowns: ['Which plan tier gets the export?'] }));
// A ticket held inside its batch with a triage question of its own: the question is asked by its text.
const HELD = repo('acme__h', {
  'H-1': { key: 'H-1', state: 'running' },
  'H-2': { key: 'H-2', state: 'parked', held_by: 'H-1', open_questions: 1, park: { question: 'held by orchestrator: blocked by H-1' } },
  'H-3': { key: 'H-3', state: 'parked', held_by: 'H-1', open_questions: 1, park: { question: 'held by orchestrator: blocked by H-1' } },
});
writeFileSync(join(HELD.state, 'triage', 'H-2.json'), JSON.stringify({ unknowns: ['What is the cost of one blind audit run?'] }));
t('DS-669 a held, parked ticket\'s triage unknown is listed by its text', openQuestions(HELD).map((q) => `${q.ticket} ${q.kind}: ${q.text}`).join(' | '),
  'H-2 triage: What is the cost of one blind audit run? | H-3 triage: 1 triage question(s) open');
const C = repo('acme__c', {}, [dec('d1', 'C-1', at('2026-10-22', '09:00').toISOString()), dec('d2', 'C-2', at('2026-10-22', '10:00').toISOString())]);
const list = [A, B, C];
const dir = join(root, 'digest');

const r1 = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-22', '17:01'), dir, list, bin: BIN, self: 'acme__a' });
t('AC1 the first pass past 17:00 sends the digest', r1.status, 'sent');
t('AC1 the push names the counts', /^Check-in 17:00: 2 question\(s\), 2 decision\(s\) across 3 repo\(s\)\./.test(r1.push?.text), true);
const page = readFileSync(r1.page, 'utf8');
t('AC1 the page groups by repo', ['## acme__a', '## acme__b', '## acme__c'].every((h) => page.includes(h)), true);
t('AC1 a parked question is listed', page.includes('`A-1` (parked): which empty-state copy?'), true);
t('a hold is not a question', page.includes('A-2'), false);
t('AC1 a triage unknown is listed by its text', page.includes('`B-1` (triage): Which plan tier gets the export?'), true);
t('AC1 each decision is listed with its override command', page.includes('id `d1`') && page.includes('override acme__c d1'), true);

const r2 = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-22', '17:04'), dir, list, bin: BIN, self: 'acme__b' });
t('AC4 a pass in another repo past the same slot sends nothing', `${r2.status} ${r2.push}`, 'not_due null');
const again = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-22', '17:04'), dir, list, bin: BIN, self: 'acme__a' });
t('the building repo keeps the same push until the next slot, for a failed notification to retry', again.push?.key, 'digest:2026-10-22T17:00');

// AC4: a lock held by a live process makes the other caller leave the slot to it.
const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)']);
const held = await takeBorrowLock({ dir, name: 'digest.lock.d', waitMs: 0, pid: holder.pid });
t('the lock is taken', held.ok, true);
t('AC4 a contended lock leaves the slot to its holder', (await checkin({ times: DEFAULT_TIMES, now: at('2026-10-23', '08:01'), dir, list, bin: BIN })).status, 'busy');
holder.kill();
await new Promise((res) => holder.on('exit', res));
const freed = await takeBorrowLock({ dir, name: 'digest.lock.d', waitMs: 0 });
t('a lock whose holder died is cleared', freed.ok, true);
freed.release();

// AC7: answering from the digest goes through that repo's answer.mjs and marks the page.
process.env.DESK_HOME = join(BIN, '..');
const ans = answer({ slug: 'acme__a', ticket: 'A-1', text: 'Use "Nothing here yet"', dir, list, bin: BIN, now: new Date('2026-10-22T17:10:00.000Z') });
t('AC7 the answer is recorded', ans.ok, true);
t('AC7 it reaches the ticket as answer.mjs records it', readFileSync(join(A.state, 'briefings', 'A-1.md'), 'utf8').includes('Use "Nothing here yet"'), true);
t('AC7 the page marks the question answered', readFileSync(r1.page, 'utf8').includes('- [x] `A-1` (parked): which empty-state copy? — answered 2026-10-22T17:10:00.000Z'), true);
t('an unknown repo is refused', answer({ slug: 'nope', ticket: 'A-1', text: 'x', dir, list, bin: BIN }).ok, false);

// AC8: an override is logged with who and when, and marked on the page.
const ov = override({ slug: 'acme__c', id: 'd2', choice: 'b', dir, list, by: 'Ben', now: new Date('2026-10-22T17:12:00.000Z') });
const o = readDecisions(C.state).overrides[0];
t('AC8 the override is recorded with who and when', `${ov.ok} ${o?.override_of} ${o?.chose} ${o?.was} ${o?.by} ${o?.at}`, 'true d2 b a Ben 2026-10-22T17:12:00.000Z');
t('AC8 the page marks the decision overridden', readFileSync(r1.page, 'utf8').includes('id `d2` — overridden to **b** by Ben'), true);
t('a decision is overridden once', override({ slug: 'acme__c', id: 'd2', choice: 'a', dir, list, by: 'Ben' }).ok, false);
t('an unknown decision is refused', override({ slug: 'acme__c', id: 'zz', choice: 'a', dir, list, by: 'Ben' }).ok, false);

// AC5 and AC11: nothing ran at 08:00; the first pass after covers everything since the last digest,
// and B-1's question, still open, is listed again.
appendFileSync(join(C.state, 'decisions.jsonl'), `${JSON.stringify(dec('d3', 'C-3', at('2026-10-22', '17:30').toISOString()))}\n`);
const r3 = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-23', '10:30'), dir, list, bin: BIN, self: 'acme__a' });
const page3 = readFileSync(r3.page, 'utf8');
t('AC5 the missed 08:00 slot is sent by the first pass after it', `${r3.status} ${r3.slot}`, 'sent 2026-10-23T08:00');
t('AC5 it covers the decision taken since the last digest, and no earlier one', page3.includes('id `d3`') && !page3.includes('id `d1`'), true);
t('AC11 an unanswered question is listed again at the next check-in', page3.includes('`B-1` (triage)'), true);
t('AC7 an answered question is not', page3.includes('`A-1`'), false);
writeFileSync(A.queue, JSON.stringify({ batch: 'b', tickets: { 'A-1': { key: 'A-1', state: 'parked', park: { question: 'which empty-state copy?', since: '2026-10-23T11:00:00.000Z' } } } }));
const r3b = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-23', '17:01'), dir, list, bin: BIN, self: 'acme__a' });
t('the same question parked again after an answer is listed and pushed as new', `${readFileSync(r3b.page, 'utf8').includes('`A-1` (parked)')} ${r3b.push?.key}`, 'true digest:2026-10-23T17:00');

t('a decision taken since is new, so the missed slot pushes', r3.push?.key, 'digest:2026-10-23T08:00');

// AC6: nothing new since the last digest. B-1 is still open and listed, but the last page listed it.
const r4 = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-24', '08:05'), dir, list, bin: BIN, self: 'acme__a' });
t('AC6 nothing new: no push', `${r4.status} ${r4.push}`, 'sent null');
t('AC11 the carried question is still on the page', readFileSync(r4.page, 'utf8').includes('`B-1` (triage)'), true);
const r5 = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-24', '17:05'), dir, list: [repo('acme__e', {})], bin: BIN, self: 'acme__a' });
t('AC6 with nothing open at all, the page says there is nothing to answer', `${r5.push} ${readFileSync(r5.page, 'utf8').includes('Nothing to answer')}`, 'null true');

// AC9 and AC10: only a production-broken park is pushed between check-ins.
const urgent = urgentParks([{ key: 'X-1', question: 'PRODUCTION BROKEN: checkout 500s' }, { key: 'X-2', question: 'which copy?' }], 'acme__x');
t('AC9 a production-broken park is pushed alone', urgent.map((u) => u.key).join(' '), 'urgent:acme__x:X-1');

// A question put off with the same inputs is listed once under "Put off", not as a question;
// one whose inputs changed is a question saying what changed; a check made instead of asking is listed.
const P = repo('acme__p', {
  'P-1': { key: 'P-1', state: 'parked', park: { question: 'Rotate the prod DB password?', inputs: { env: 'prod' } } },
  'P-2': { key: 'P-2', state: 'parked', park: { question: 'rotate the prod db password', inputs: { env: 'prod' } } },
  'P-3': { key: 'P-3', state: 'parked', park: { question: 'Which plan tier?', inputs: { pr: '2' } } },
}, [{ id: 'c1', kind: 'check', at: at('2026-10-25', '09:00').toISOString(), ticket: 'P-4', question: 'Is the DNS record in?', checked: 'dig +short api.acme.dev', showed: '203.0.113.7' }]);
// Each ticket is put off on its own entry (DS-1110), with a deadline well past the run.
addPutOff(putOffEntry({ question: 'Rotate the prod DB password?', ticket: 'P-1', inputs: { env: 'prod' }, by: 'Ben', at: '2026-10-21T09:00:00.000Z', days: 3650 }), P.state);
addPutOff(putOffEntry({ question: 'rotate the prod db password', ticket: 'P-2', inputs: { env: 'prod' }, by: 'Ben', at: '2026-10-21T09:00:00.000Z', days: 3650 }), P.state);
addPutOff(putOffEntry({ question: 'Which plan tier?', ticket: 'P-3', inputs: { pr: '1' }, by: 'Ben', at: '2026-10-21T09:00:00.000Z', days: 3650 }), P.state);
const r6 = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-25', '17:01'), dir, list: [P], bin: BIN, self: 'acme__p' });
const page6 = readFileSync(r6.page, 'utf8');
t('DS-143 AC6 a put-off question is not asked', page6.includes('`P-1` (parked)') || page6.includes('`P-2` (parked)'), false);
t('DS-143 AC6 it is listed once under Put off', page6.includes('### Put off') && page6.split('\n').filter((l) => l.startsWith('- `P-1`, `P-2`: Rotate the prod DB password?')).length, 1);
t('DS-1110 each ticket on the same words has its own date and its own ask-again', ['P-1', 'P-2'].map((k) => page6.includes(`  \`${k}\`, put off on 2026-10-21 by Ben, 4 days ago; ask it now: \`node ${join(BIN, 'digest.mjs')} ask-again acme__p ${k}\``)).join(' '), 'true true');
t('DS-1113 AC1 a put-off says how long ago and how many tickets it holds', page6.split('\n').some((l) => l.startsWith('- `P-1`, `P-2`: Rotate the prod DB password? 0 tickets held behind it;')), true);
t('DS-1113 AC1 and each ticket on it says its age', page6.includes('  `P-1`, put off on 2026-10-21 by Ben, 4 days ago; ask it now:'), true);

// DS-1113 AC1: 14 put-offs of mixed kinds (12 parked tickets' questions and two needs-you items) list
// the 10 that hold the most, each with its age and held count, and a +4 line.
{
  const tickets = {};
  for (let i = 1; i <= 12; i++) {
    const k = `M-${String(i).padStart(2, '0')}`;
    tickets[k] = { key: k, state: 'parked', park: { question: `Which copy for ${k}?` } };
  }
  // M-12 holds three tickets, M-11 one (and that one holds another, so two).
  const held = (k, by) => ({ key: k, state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by}` } });
  Object.assign(tickets, { 'W-1': held('W-1', 'M-12'), 'W-2': held('W-2', 'M-12'), 'W-3': held('W-3', 'M-12'), 'W-4': held('W-4', 'M-11'), 'W-5': held('W-5', 'W-4') });
  const M = repo('acme__many', tickets);
  for (let i = 1; i <= 12; i++) {
    const k = `M-${String(i).padStart(2, '0')}`;
    addPutOff(putOffEntry({ question: `Which copy for ${k}?`, ticket: k, inputs: {}, by: 'Ben', at: `2026-10-${String(i).padStart(2, '0')}T09:00:00.000Z`, days: 3650 }), M.state);
  }
  const items = [
    { key: 'OPS-7', kind: 'step', need: 'Run the staging migration', at: '2026-10-20T09:00:00.000Z', by: 'Ben', held: 5 },
    { key: 'base-push', kind: 'base-push', need: 'Push the batch base', at: '2026-10-24T09:00:00.000Z', by: null, held: 0 },
    // needs-you's own row for a parked ticket the page already lists as a question: not listed twice.
    { key: 'M-01', kind: 'parked', need: 'Which copy for M-01?', at: '2026-10-01T09:00:00.000Z', by: 'Ben', held: 0, row: true },
  ];
  const rM = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-27', '17:01'), dir: join(root, 'digest-many'), list: [M], bin: BIN, self: 'acme__many',
    putOffs: () => new Map([[M.state, items]]) });
  const pageM = readFileSync(rM.page, 'utf8').split('\n');
  const section = pageM.slice(pageM.indexOf('### Put off') + 2);
  const listed = section.slice(0, section.indexOf('')).filter((l) => l.startsWith('- '));
  t('DS-1113 AC1 ten put-offs are listed, then a +4 line', `${listed.length} ${listed.at(-1)}`, '11 - +4 more, each holding no more tickets than those above: desk-q lists every one under Put off');
  t('DS-1113 AC1 most held first, then longest put off', listed.slice(0, 5).map((l) => /^- `([^`]+)`/.exec(l)[1]).join(' '), 'OPS-7 M-12 M-11 M-01 M-02');
  t('DS-1113 AC1 a needs-you item says its kind, age and held count, with no ask-again',
    `${listed[0]} ${pageM[pageM.indexOf(listed[0]) + 1].includes('ask-again')}`, '- `OPS-7` (step): Run the staging migration Put off on 2026-10-20 by Ben, 7 days ago; 5 tickets held behind it; asked again when its inputs change. false');
  t('DS-1113 AC1 a parked ticket says its age and held count', listed[1], '- `M-12`: Which copy for M-12? Put off on 2026-10-12 by Ben, 15 days ago; 3 tickets held behind it; asked again when its inputs change.');
  t('DS-1113 AC1 the headline counts all 14 put off', readFileSync(rM.page, 'utf8').includes('; 14 put off'), true);
  // A repo-level item keyed to a listed ticket (a dropped-blocker link) is its own put-off; only a ticket row is dropped.
  const link = { key: 'M-02', kind: 'link', need: 'Drop the link to X-9', at: '2026-10-05T09:00:00.000Z', by: 'Ben', held: 0 };
  t('DS-1113 AC1 a link put off on a listed ticket is still listed, its ticket row is not',
    putOffList(M, undefined, new Set(), [link, { ...link, kind: 'parked', row: true }]).filter((p) => p.tickets.includes('M-02')).map((p) => p.kind ?? 'question').join(), 'question,link');
}
t('DS-143 AC7 changed inputs are asked, saying what changed', page6.includes('`P-3` (parked): Which plan tier? (Changed since Ben put it off on 2026-10-21: pr 1 → 2.)'), true);
t('DS-143 AC2 a check made instead of asking is listed with what it showed', page6.includes('### Checked instead of asking') && page6.includes('`P-4`: Is the DNS record in? Checked dig +short api.acme.dev: 203.0.113.7'), true);
t('DS-143 the push counts the questions and checks, not the put-off ones', r6.push?.text.includes('1 question(s), 0 decision(s), 1 check(s)'), true);
const regFile = join(P.state, 'not-now.jsonl');
const regOk = readFileSync(regFile, 'utf8');
appendFileSync(regFile, '{"key": "torn');
t('DS-143 AC8 an unreadable register asks the put-off question as today', openQuestions(P).map((q) => q.ticket).join(' '), 'P-1 P-2 P-3');
writeFileSync(regFile, regOk);
t('DS-143 ask-again takes it out of the register', askAgain({ slug: 'acme__p', ticket: 'P-1', list: [P] }).ok, true);
t('DS-143 and it is a question again, while P-2 on the same words stays put off on its own entry', openQuestions(P).map((q) => q.ticket).join(' '), 'P-1 P-3');
// Answered "not now" from the digest, it is put off, and ask-again still brings it back.
process.env.DESK_CONFIG = join(root, 'none.md');
t('DS-143 AC5 a not-now answer from the digest is recorded', answer({ slug: 'acme__p', ticket: 'P-1', text: 'not now', dir, list: [P], bin: BIN }).ok, true);
t('DS-143 AC6 and puts it off', openQuestions(P).map((q) => q.ticket).join(' '), 'P-3');
askAgain({ slug: 'acme__p', ticket: 'P-1', list: [P] });
t('DS-143 ask-again after a not-now answer from the digest asks it again', openQuestions(P, JSON.parse(readFileSync(join(dir, 'answered.json'), 'utf8'))).map((q) => q.ticket).join(' '), 'P-1 P-3');

// DS-180: a park Jira already has as Done is not asked, and is named once; a repo whose Jira cannot be
// read, or that has none, lists every park and says so. The Jira search is stubbed.
let searches = [];
const stubJira = (statuses, fail = null) => (where, jql, max) => {
  const keys = /^key in \((.*)\)$/.exec(jql)[1].split(', ');
  searches.push({ keys, max });
  if (fail) return { ok: false, why: fail };
  return { ok: true, issues: keys.filter((k) => statuses[k]).map((k) => ({ key: k, fields: { status: { statusCategory: { key: statuses[k] } } } })) };
};
const here = () => ({ cwd: root, env: process.env });
const parked = (key, question) => ({ key, state: 'parked', park: { question } });
const VP = repo('acme__voicepa', { 'VPL-259': parked('VPL-259', 'which voice?'), 'VPL-271': parked('VPL-271', 'which locale?'), 'VPL-300': parked('VPL-300', 'which greeting?') });
const ND = repo('acme__nodone', { 'N-1': parked('N-1', 'which tier?') });
const STATUS = { 'VPL-259': 'done', 'VPL-271': 'done', 'VPL-300': 'indeterminate', 'N-1': 'new' };
const before = [VP, ND].map((r) => readFileSync(r.queue, 'utf8'));
const r7 = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-26', '08:01'), dir, list: [VP, ND], bin: BIN, self: 'acme__voicepa',
  checkJira: (r) => doneParks(r, { target: here, search: stubJira(STATUS) }) });
const page7 = readFileSync(r7.page, 'utf8');
t('DS-180 AC1 a park Done in Jira is not asked; one In Progress is', `${page7.includes('`VPL-259` (parked)')} ${page7.includes('`VPL-271` (parked)')} ${page7.includes('`VPL-300` (parked): which greeting?')}`, 'false false true');
t('DS-180 AC2 the repo names its Done parks in one line', page7.includes('## acme__voicepa\n\n2 parked tickets are Done in Jira; their orchestrators can drop them: VPL-259, VPL-271\n'), true);
t('DS-180 AC3 a repo with no Done parks has no Done line', page7.split('## acme__nodone')[1].includes('Done in Jira'), false);
t('DS-180 the push counts only what is asked', r7.push?.text.includes('2 question(s)'), true);
t('DS-180 AC7 no queue changed', [VP, ND].map((r) => readFileSync(r.queue, 'utf8')).every((s, i) => s === before[i]), true);
const one = doneParks(repo('acme__one', { 'O-1': parked('O-1', 'q?') }), { target: here, search: stubJira({ 'O-1': 'done' }) });
t('DS-180 one Done park reads in the singular', jiraLine('acme__one', one),'1 parked ticket is Done in Jira; its orchestrator can drop it: O-1');

// AC4: 250 parks are three `key in (...)` searches of at most 100 keys, each key asked once.
const many = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`M-${i + 1}`, parked(`M-${i + 1}`, `q${i}?`)]));
searches = [];
const m = doneParks(repo('acme__many', many), { target: here, search: stubJira({ 'M-7': 'done', 'M-250': 'done' }) });
t('DS-180 AC4 250 parks are three searches', searches.length, 3);
t('DS-180 AC4 of at most 100 keys each, every key once', `${searches.every((s) => s.keys.length <= 100 && s.max === s.keys.length)} ${new Set(searches.flatMap((s) => s.keys)).size} ${searches.flatMap((s) => s.keys).length}`, 'true 250 250');
t('DS-180 AC4 and the Done ones are found across chunks', m.done.join(' '), 'M-250 M-7');

// AC5: Jira unreachable: the digest is still written, lists every park, and says Jira was not checked.
const r8 = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-26', '17:01'), dir, list: [VP, ND], bin: BIN, self: 'acme__voicepa',
  checkJira: (r) => doneParks(r, { target: here, search: stubJira(STATUS, r.slug === 'acme__voicepa' ? 'desk-jira: HTTP 401 from Jira' : null) }) });
const page8 = readFileSync(r8.page, 'utf8');
t('DS-180 AC5 an unreachable Jira still writes the digest', r8.status, 'sent');
t('DS-180 AC5 every park of that repo is listed', ['VPL-259', 'VPL-271', 'VPL-300'].every((k) => page8.includes(`\`${k}\` (parked)`)), true);
t('DS-180 AC5 with a line saying Jira was not checked', page8.includes('Jira status was not checked for acme__voicepa (desk-jira: HTTP 401 from Jira), so its parks are listed as usual.'), true);
t('DS-180 AC5 a search that throws reads the same', doneParks(VP, { target: here, search: () => { throw new Error('ETIMEDOUT'); } }).unchecked, 'ETIMEDOUT');

// The search itself, through a fake desk-jira: a reply with no issue list, or with more pages behind it,
// is a failure rather than "none Done"; a refusal carries its last line.
const fakeBin = join(root, 'fakebin');
mkdirSync(fakeBin, { recursive: true });
writeFileSync(join(fakeBin, 'desk-jira'), '#!/bin/sh\ncat "$FAKE_JIRA_OUT"\n[ -n "$FAKE_JIRA_ERR" ] && { echo "$FAKE_JIRA_ERR" >&2; exit 1; }\nexit 0\n', { mode: 0o755 });
const fakeOut = join(root, 'fake-jira.json');
const viaFake = (body, err = '') => {
  writeFileSync(fakeOut, body);
  return jiraSearch({ cwd: root, env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_JIRA_OUT: fakeOut, FAKE_JIRA_ERR: err } }, 'key in (A-1)', 1);
};
t('DS-180 a search reply with issues is read', viaFake('{"issues":[{"key":"A-1"}]}').issues?.[0]?.key, 'A-1');
t('DS-180 a reply with no issue list is a failure', viaFake('{"errorMessages":["bad"]}').why, 'desk-jira search returned no issue list (bad)');
t('DS-180 a reply with more pages behind it is a failure', viaFake('{"issues":[],"nextPageToken":"x"}').ok, false);
t('DS-180 a refused search says why', viaFake('', 'desk-jira: HTTP 401').why, 'desk-jira: HTTP 401');
{
  writeFileSync(fakeOut, '{"issues":[{"key":"A-1"}],"nextPageToken":"x"}');
  const env = { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_JIRA_OUT: fakeOut, FAKE_JIRA_ERR: '' };
  t('#1394 a partial search takes the page and says more lies behind it', JSON.stringify(jiraSearch({ cwd: root, env, partial: true }, 'project = A', 1)), '{"ok":true,"issues":[{"key":"A-1"}],"more":true}');
}

// AC6: no desk config, or a Tracker that is not jira: every park listed, not-checked line; others checked.
mkdirSync(join(root, 'cfg', 'repos', 'acme__nodone'), { recursive: true });
writeFileSync(join(root, 'cfg', 'repos', 'acme__nodone', 'config.md'), '# desk config\n\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `none` |\n');
t('DS-180 AC6 a repo with no desk config is not checked', jiraTarget(VP).why, 'it has no desk config');
t('DS-180 AC6 a repo whose Tracker is none is not checked', jiraTarget(ND).why, 'its §4 Tracker is none');
searches = [];
const r9 = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-27', '08:01'), dir, list: [VP, ND], bin: BIN, self: 'acme__voicepa',
  checkJira: (r) => doneParks(r, { target: r.slug === 'acme__nodone' ? jiraTarget : here, search: stubJira(STATUS) }) });
const page9 = readFileSync(r9.page, 'utf8');
t('DS-180 AC6 the repo with no Jira lists every park and says it was not checked', page9.includes('`N-1` (parked)') && page9.includes('Jira status was not checked for acme__nodone (its §4 Tracker is none), so its parks are listed as usual.'), true);
t('DS-180 AC6 and other repos are checked as normal', `${page9.includes('`VPL-259` (parked)')} ${searches.map((s) => s.keys.join(',')).join(' ')}`, 'false VPL-259,VPL-271,VPL-300');
t('DS-180 AC7 no queue changed across every run', [VP, ND].map((r) => readFileSync(r.queue, 'utf8')).every((s, i) => s === before[i]), true);

// DS-306: every batch in a repo. acme__x has a standing batch and a named one, X-1, with a park in
// each, plus an archived batch; acme__y has only a named batch with a decision log.
const H = join(root, 'h'); const SR = join(root, 's');
const nest = (slug, batch, tickets, decisions = []) => {
  const tail = batch ? ['batches', batch] : [];
  mkdirSync(join(SR, slug, ...tail, 'triage'), { recursive: true });
  if (tickets) { mkdirSync(join(H, 'repos', slug, ...tail), { recursive: true }); writeFileSync(join(H, 'repos', slug, ...tail, 'queue.json'), JSON.stringify({ batch: batch ?? 'standing', tickets })); }
  if (decisions.length) writeFileSync(join(SR, slug, ...tail, 'decisions.jsonl'), decisions.map((d) => `${JSON.stringify(d)}\n`).join(''));
};
nest('acme__x', null, { 'S-1': { key: 'S-1', state: 'parked', park: { question: 'which standing copy?' } } });
nest('acme__x', 'X-1', { 'X-2': { key: 'X-2', state: 'parked', park: { question: 'which feature copy?' } } });
nest('acme__x', '.done', { 'X-9': { key: 'X-9', state: 'parked', park: { question: 'archived?' } } });
nest('acme__y', 'Y-1', null, [dec('y1', 'Y-2', at('2026-10-27', '12:00').toISOString())]);
const two = repos({ home: H, root: SR });
t('DS-306 every batch is listed, the standing one first, an archived one not', two.map((r) => `${r.slug}/${r.batch ?? '-'}`).join(' '), 'acme__x/- acme__x/X-1 acme__y/Y-1');
t('DS-306 a named batch reads its own queue and state folder', `${two[1].queue} ${two[1].state}`, `${join(H, 'repos', 'acme__x', 'batches', 'X-1', 'queue.json')} ${join(SR, 'acme__x', 'batches', 'X-1')}`);
const selfX1 = repos({ home: H, root: SR, self: { slug: 'acme__x', batch: 'X-1', state: two[1].state, queue: two[1].queue, self: true } });
t('DS-306 the calling batch stays its own entry, and its repo\'s other batches are the caller\'s too', selfX1.map((r) => `${r.slug}/${r.batch ?? '-'}/${r.self ?? false}`).join(' '), 'acme__x/-/true acme__x/X-1/true acme__y/Y-1/false');
const r10 = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-27', '17:01'), dir, list: two, bin: BIN, self: 'acme__x', promote: () => null, checkJira: () => null });
const page10 = readFileSync(r10.page, 'utf8');
const section = (h) => { const from = page10.indexOf(`${h}\n`); if (from < 0) return ''; const next = page10.indexOf('\n## ', from + 1); return page10.slice(from, next < 0 ? undefined : next); };
t('DS-306 AC1 the named batch\'s park is listed under the repo and X-1', section('## acme__x, batch X-1').includes('`X-2` (parked): which feature copy?'), true);
t('DS-306 AC2 the standing batch\'s park is listed under the repo too', section('## acme__x').includes('`S-1` (parked): which standing copy?') && !section('## acme__x').includes('X-2'), true);
t('DS-306 AC2 a named batch\'s decision log is read', section('## acme__y, batch Y-1').includes('id `y1`'), true);
t('DS-306 an archived batch asks nothing', page10.includes('X-9'), false);
t('DS-306 the push counts repos, not batches', /2 question\(s\), 1 decision\(s\) across 2 repo\(s\)/.test(r10.push?.text), true);
const ansX = answer({ slug: 'acme__x', ticket: 'X-2', text: 'Use "Coming soon"', dir, list: two, bin: BIN, now: new Date('2026-10-27T17:10:00.000Z') });
t('DS-306 an answer reaches the batch that holds the ticket', `${ansX.ok} ${existsSync(join(two[1].state, 'briefings', 'X-2.md'))} ${existsSync(join(two[0].state, 'briefings', 'X-2.md'))}`, 'true true false');
t('DS-306 and marks it under that batch\'s heading', readFileSync(r10.page, 'utf8').includes('- [x] `X-2` (parked): which feature copy? — answered'), true);
const ovY = override({ slug: 'acme__y', id: 'y1', choice: 'b', dir, list: two, by: 'Ben', now: new Date('2026-10-27T17:12:00.000Z') });
t('DS-306 an override is logged in the batch whose log took the call', `${ovY.ok} ${readDecisions(two[2].state).overrides[0]?.override_of}`, 'true y1');

// DS-280 AC8: a Merging PR with no change for 2 hours or more is listed with how long and the check
// holding it; one that changed within the 2 hours, or that the last pass put in Needs you, is not.
const now11 = at('2026-10-28', '17:01');
const minsBefore = (m) => new Date(now11.getTime() - m * 60000).toISOString();
const prDone = (pr, changed, checks, g = 'merging') => ({ key: `M-${pr}`, state: 'done', result: { pr }, group: { g, at: minsBefore(300) },
  pr_status: { pr, state: 'OPEN', url: `https://github.com/acme/m/pull/${pr}`, checks, changed_at: minsBefore(changed), at: minsBefore(1) } });
const lintRed = { name: 'Lint', status: 'completed', conclusion: 'failure' }, e2eRun = { name: 'e2e', status: 'in_progress', conclusion: null, runner: true };
const M = repo('acme__m', { 'M-1': prDone(1, 130, [lintRed]), 'M-2': prDone(2, 30, [lintRed]), 'M-3': prDone(3, 120, [e2eRun]), 'M-4': prDone(4, 600, [lintRed], 'needs') });
const r11 = await checkin({ times: DEFAULT_TIMES, now: now11, dir, list: [M], bin: BIN, self: 'acme__m', promote: () => null, checkJira: () => null });
const page11 = readFileSync(r11.page, 'utf8');
t('DS-280 AC8 the digest lists each Merging PR unchanged for 2h or more, how long, and the check holding it, longest first',
  page11.slice(page11.indexOf('### Merging')).split('\n').slice(0, 5).join('\n'),
  '### Merging, no change for 2h or more\n\n- `M-1` [#1](https://github.com/acme/m/pull/1): Lint failed · no change for 2h 10m\n- `M-3` [#3](https://github.com/acme/m/pull/3): e2e running · no change for 2h\n');
t('DS-280 AC8 the page\'s count line says so', page11.includes('; 2 merging PR(s) with no change for 2h or more.'), true);

// DS-1005 AC4: a park waiting on a clears-when since before the previous check-in, with tickets held
// behind it, is named with how many wait behind it; one parked since that slot, or with none behind, is not.
{
  const iso = (hm) => at('2026-11-25', hm).toISOString();
  const waits = (key, since) => ({ key, state: 'parked', park: { question: 'waiting on its stacked base', since, clears_when: { kind: 'pr-merged', pr: 7 } } });
  const heldBy = (key, by) => ({ key, state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by}` } });
  const W = repo('acme__w', {
    'W-1': waits('W-1', iso('07:00')), 'W-2': heldBy('W-2', 'W-1'), 'W-3': heldBy('W-3', 'W-2'),
    'W-4': waits('W-4', iso('09:00')), 'W-5': heldBy('W-5', 'W-4'),
    'W-6': waits('W-6', iso('07:00')),
  });
  const r1005 = await checkin({ times: DEFAULT_TIMES, now: at('2026-11-25', '17:01'), dir: join(root, 'digest1005'), list: [W], bin: BIN, self: 'acme__w', promote: () => null, checkJira: () => null });
  const page1005 = readFileSync(r1005.page, 'utf8');
  t('DS-1005 AC4 a wait older than the last check-in is named with the tickets held behind it, transitively',
    page1005.slice(page1005.indexOf('### Waiting')).split('\n').slice(0, 4).join('\n'),
    `### Waiting since before the last check-in, with tickets held behind\n\n- \`W-1\`: waiting on PR #7 merged since ${iso('07:00').slice(0, 16).replace('T', ' ')} · 2 ticket(s) held behind it\n`);
  t('DS-1005 AC4 negative: one parked since that check-in, or with nothing behind it, is not', /`W-4`|`W-6`/.test(page1005), false);
  t('DS-1005 AC4 the push says so', /1 wait\(s\) holding tickets/.test(r1005.push?.text), true);
}

// DS-1861 AC2: a park or triage question on a ticket assigned to someone else is not asked of the person.
{
  mkdirSync(join(root, 'cfg', 'repos', 'acme__o'), { recursive: true });
  writeFileSync(join(root, 'cfg', 'repos', 'acme__o', 'config.md'), '# desk config\n\n## 1. Who you are\n| Field | Value |\n|---|---|\n| Jira display name | `Avery Dev` |\n');
  const O = repo('acme__o', { 'O-1': parked('O-1', 'which plan name?'), 'O-2': parked('O-2', 'which tier?'), 'O-3': { key: 'O-3', state: 'triaged', open_questions: 1 }, 'O-4': { key: 'O-4', state: 'triaged', open_questions: 1 } });
  const assigned = { 'O-1': 'Chris Anthony', 'O-2': 'Avery Dev', 'O-3': 'Chris Anthony', 'O-4': 'Avery Dev' };
  for (const [k, assignee] of Object.entries(assigned)) writeFileSync(join(O.state, 'triage', `${k}.json`), JSON.stringify({ ticket: k, assignee, unknowns: [`${k} unknown?`] }));
  const r1861 = await checkin({ times: DEFAULT_TIMES, now: at('2026-11-26', '17:01'), dir: join(root, 'digest1861'), list: [O], bin: BIN, self: 'acme__o', promote: () => null, checkJira: () => null });
  const page1861 = readFileSync(r1861.page, 'utf8');
  t('DS-1861 AC2 the digest asks the person\'s own park and triage question, and neither of another assignee\'s', Object.keys(assigned).filter((k) => page1861.includes(`\`${k}\` (`)).join(), 'O-2,O-4');
  t('DS-1861 AC2 and its push counts only those', r1861.push?.text.includes('2 question(s)'), true);
  // The same of the PRs a later push put under a merge hold, and of the checks after merge.
  const held = (key, pr) => ({ key, state: 'done', result: { pr }, pr_status: { pr, state: 'OPEN', url: `https://github.com/acme/h/pull/${pr}` }, new_holds: ['infra/main.tf'] });
  mkdirSync(join(root, 'cfg', 'repos', 'acme__m'), { recursive: true });
  writeFileSync(join(root, 'cfg', 'repos', 'acme__m', 'config.md'), readFileSync(join(root, 'cfg', 'repos', 'acme__o', 'config.md'), 'utf8'));
  const M = repo('acme__m', { 'M-1': held('M-1', 31), 'M-2': held('M-2', 32) });
  for (const [k, assignee] of [['M-1', 'Chris Anthony'], ['M-2', 'Avery Dev']]) writeFileSync(join(M.state, 'triage', `${k}.json`), JSON.stringify({ ticket: k, assignee }));
  const pageM = readFileSync((await checkin({ times: DEFAULT_TIMES, now: at('2026-11-26', '17:01'), dir: join(root, 'digest1861m'), list: [M], bin: BIN, self: 'acme__m', promote: () => null, checkJira: () => null })).page, 'utf8');
  // One held for an approval of the person's own PR, whose reviewer requested changes, says so.
  mkdirSync(join(root, 'cfg', 'repos', 'acme__a'), { recursive: true });
  writeFileSync(join(root, 'cfg', 'repos', 'acme__a', 'config.md'), '# desk config\n\n## 1. Who you are\n| Field | Value |\n|---|---|\n| GitHub handle | `acme-dev` |\n\n## 4. Repo\n\n### People, by role\n\n| Role | Currently | Confirmed |\n|---|---|---|\n| Code reviewer | `Chris Anthony (@mousedown)` | `yes` |\n');
  const own = held('A-1', 41);
  const A = repo('acme__a', { 'A-1': { ...own, merge_blocked: 'merge hold: a code owner must approve it — `infra/**`', approval_asked: { pr: 41, head: 'a1', to: ['mousedown'], at: '2026-11-26T08:00:00.000Z' }, pr_status: { ...own.pr_status, head: 'a1', author: 'acme-dev', approvals: [], answers: [{ by: 'mousedown', state: 'CHANGES_REQUESTED', at: '2026-11-26T09:00:00Z' }] } } });
  const pageA = readFileSync((await checkin({ times: DEFAULT_TIMES, now: at('2026-11-26', '17:01'), dir: join(root, 'digest1861a'), list: [A], bin: BIN, self: 'acme__a', promote: () => null, checkJira: () => null })).page, 'utf8');
  // A draft of the person's own that a later push put under a code owner's approval, which the merge driver notes nothing on.
  const draft = (key, pr, hold) => { const x = held(key, pr); return { ...x, hold_read: { pr, hold }, pr_status: { ...x.pr_status, isDraft: true, author: 'acme-dev', approvals: [] } }; };
  const D = repo('acme__a', { 'D-1': draft('D-1', 51, 'merge hold: code-owner approval — `infra/**`'), 'D-2': draft('D-2', 52, 'merge hold: apply the migration first — `infra/**`') });
  const pageD = readFileSync((await checkin({ times: DEFAULT_TIMES, now: at('2026-11-26', '17:01'), dir: join(root, 'digest1861d'), list: [D], bin: BIN, self: 'acme__a', promote: () => null, checkJira: () => null })).page, 'utf8');
  t('DS-1861 AC1 a draft whose new hold wants its reviewer\'s approval is not counted as the person\'s merge, and one held for another step is', [pageD.includes('/pull/51'), pageD.includes('/pull/52'), pageD.includes('1 PR(s) that now need your merge')].join(), 'false,true,true');
  t('DS-1861 AC1 and one whose reviewer requested changes says what they answered', pageA.includes('It waits first on its approval, which you cannot give, as your account opened it: @mousedown requested changes, so settle them, then ask @mousedown to review it again'), true);
  t('DS-1861 AC2 "Now needs your merge" lists and counts the PR on the person\'s ticket alone', `${pageM.includes('1 PR(s) that now need your merge')} ${pageM.includes('`M-2` [#32]')} ${pageM.includes('`M-1`')}`, 'true true false');
  const { followsOf } = await import('../desk/bin/digest.mjs');
  const check = (key, more) => ({ t: { key: `follow:${key}` }, item: { kind: 'follow', ticket: key, need: `${key} is on main. Check: look.`, ...more } });
  t('DS-1861 AC2 a check after merge handed to someone else is not among the person\'s', followsOf({ slug: 'acme__w', state: '/nonexistent', queue: '/nonexistent/q.json' }, { ok: true, entries: new Map() }, () => [check('M-1', { fyi: true, owner: 'Chris Anthony' }), check('M-2')]).map((f) => f.ticket).join(), 'M-2');
}

// issue-1384: a page whose only news is work a session claimed still shows it, and counts it.
{
  const { renderPage } = await import('../desk/bin/digest.mjs');
  const only = renderPage({ slot: '2026-11-25T08:00', since: null, groups: [{ slug: 'acme__w', questions: [], decisions: [], sessions: [{ ticket: 'W-1', session: 'sess-w' }] }] });
  t('issue-1384 a page with only claimed work lists it under its heading, and counts it',
    `${only.includes('Nothing to answer')} ${only.includes('### Being worked in a session')} ${only.includes('- `W-1`: being worked in session sess-w')} ${only.includes('; 1 being worked in a session.')}`, 'false true true true');
}
// #1625 AC4: a placed ticket the pass moved is listed with where it went and the time saved, and counted.
{
  const { renderPage } = await import('../desk/bin/digest.mjs');
  const moves = [{ at: '2026-11-27T10:15:00.000Z', key: 'W-7', from: 1, to: 6, gain_min: 60, text: 'from 1 to 6, the queue finishes about 60m sooner' }];
  const page = renderPage({ slot: '2026-11-27T17:00', since: null, groups: [{ slug: 'acme__w', questions: [], decisions: [], moves }] });
  t('#1625 AC4 the digest lists a placed ticket the pass moved, from where to where and the gain, and counts it',
    `${page.includes('Nothing to answer')} ${page.includes('### Placed tickets moved')} ${page.includes('- 2026-11-27 10:15: `W-7` moved from 1 to 6, the queue finishes about 60m sooner')} ${page.includes('; 1 placed ticket(s) moved.')}`, 'false true true true');
}
// issue-1687 AC3: follow steps are listed under their own heading, after the questions, and counted apart;
// one a session claimed says which session is checking it.
{
  const { renderPage } = await import('../desk/bin/digest.mjs');
  const follows = [{ key: 'follow:W-8', ticket: 'W-8', text: 'Check: check the invoice totals look right.', claim: null },
    { key: 'follow:W-9', ticket: 'W-9', text: 'Check: check the export opens in Excel.', claim: 'sess-9' }];
  const held = [{ ticket: 'W-2', pr: 12, url: null, text: 'touches .github/workflows' }];
  const page = renderPage({ slot: '2026-11-28T08:00', since: null, groups: [{ slug: 'acme__w', questions: [{ ticket: 'W-1', kind: 'parked', text: 'which copy?' }], decisions: [], held, follows }] });
  const at = (s) => page.indexOf(s);
  t('issue-1687 AC3 the digest lists checks after merge under their own heading, after the questions and the merges that need the person',
    `${at('### Questions') >= 0 && at('### Questions') < at('### Checks after merge')} ${at('- [ ] `W-1` (parked)') < at('### Checks after merge')} ${at('### Now needs your merge') >= 0 && at('### Now needs your merge') < at('### Checks after merge')}`, 'true true true');
  t('issue-1687 AC3 each check says what to check and how to close it, a claimed one who is checking it',
    `${page.includes('- [ ] `W-8`: Check: check the invoice totals look right.\n  once it has run, say done on `follow:W-8` in /desk-needs-you')} ${page.includes('- [ ] `W-9`: checking (sess-9) · Check: check the export opens in Excel.')}`, 'true true');
  t('issue-1687 AC3 the summary counts them apart from the questions', page.includes('1 question(s) to answer, 2 check(s) after merge, 0 decision(s) taken'), true);
  const alone = renderPage({ slot: '2026-11-28T08:00', since: null, groups: [{ slug: 'acme__w', questions: [], decisions: [], follows: follows.slice(0, 1) }] });
  t('issue-1687 AC3 a page whose only news is a check after merge still shows it', `${alone.includes('Nothing to answer')} ${alone.includes('### Checks after merge')}`, 'false true');
  const { followsOf } = await import('../desk/bin/digest.mjs');
  const fake = () => [{ t: { key: 'follow:W-8' }, item: { kind: 'follow', ticket: 'W-8', need: 'W-8 is on main since 2026-11-27. Check: check the totals. Then say done.', claim: { session: 'sess-8' } } }];
  t('issue-1687 AC3 followsOf gives each follow step from its check on, and the session claiming it',
    JSON.stringify(followsOf({ slug: 'acme__w', state: '/nonexistent', queue: '/nonexistent/q.json' }, { ok: true, entries: new Map() }, fake)),
    JSON.stringify([{ key: 'follow:W-8', ticket: 'W-8', text: 'Check: check the totals.', claim: 'sess-8' }]));
  t('DS-2027 followsOf says whether the batch still runs passes, as needs-you\'s own list does', (() => {
    let got; followsOf({ slug: 'acme__w', state: '/nonexistent', queue: '/nonexistent/q.json' }, { ok: true, entries: new Map() }, (r) => { got = r.live; return []; }); return String(got);
  })(), 'false');
  t('issue-1687 AC3 followsOf lists none where the batch cannot be read', JSON.stringify(followsOf({ slug: 'acme__w', state: '/x', queue: '/x/q.json' }, { ok: true, entries: new Map() }, () => { throw new Error('x'); })), '[]');
}
// The check-in presents each fresh park it lists as an ask, in that park's own repo's ticket ledger,
// under that ledger's lock, where that repo's ledger lever is on.
{
  const { ledgerPaths, fold } = await import('../desk/bin/ticket-ledger.mjs');
  const { readAsks } = await import('../desk/bin/ask-ledger.mjs');
  const { lock, unlock } = await import('../desk/bin/dir-lock.mjs');
  const { queueDifference } = await import('../desk/bin/queue-ledger.mjs');
  const j = JSON.stringify;
  mkdirSync(join(root, 'cfg', 'repos', 'acme__ask'), { recursive: true });
  writeFileSync(join(root, 'cfg', 'repos', 'acme__ask', 'config.md'), '## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `ledger` |\n');
  const since = '2026-10-29T06:00:00.000Z';
  const ON = repo('acme__ask', { 'K-1': { key: 'K-1', state: 'parked', park: { kind: 'question', question: 'which tier?', since } }, 'K-2': { key: 'K-2', state: 'triaged', open_questions: 1 } });
  const OFF = repo('acme__quiet', { 'Q-1': { key: 'Q-1', state: 'parked', park: { question: 'which colour?', since } } });
  // Each batch named in its ledger, as its first queue write with the lever on would.
  for (const r of [ON, OFF]) queueDifference(r.queue, { seed: true });
  const ledgerOf = (r) => ledgerPaths(dirname(r.queue)).events;
  const events = (r) => (existsSync(ledgerOf(r)) ? readFileSync(ledgerOf(r), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((e) => e.type.startsWith('ask_'));
  const opts = { times: DEFAULT_TIMES, dir, list: [OFF, ON], bin: BIN, self: 'acme__quiet', promote: () => null, checkJira: () => null };
  const d1 = await checkin({ ...opts, now: at('2026-10-29', '08:01') });
  t('a fresh park listed by the check-in is raised and presented in its own repo\'s ledger, the calling repo being another; a triage question is no ask',
    j(events(ON).map((e) => `${e.type} ${e.key} ${e.data.ask}`)), j([`ask_raised K-1 K-1:${since}`, `ask_presented K-1 K-1:${since}`]));
  const p = events(ON)[1]?.data;
  t('presented by the digest: its page, and the push that names it', j([p?.via, p?.ref, p?.notification]), j(['digest', d1.page, d1.push?.key]));
  t('a repo whose ledger lever is off gets no ask, and nothing failed', j([events(ON).length, events(OFF).length, d1.ledger]), '[2,0,[]]');
  t('the ask reads back from the fold', j(readAsks(fold(dirname(ON.queue))).map((a) => [a.key, a.presented.map((x) => x.via)])), j([['K-1', ['digest']]]));
  // The next slot lists K-1 again, no longer fresh: nothing new. A park new to it, with that repo's
  // ledger locked, is not written, and the check-in says so rather than failing.
  writeFileSync(ON.queue, JSON.stringify({ batch: 'b', tickets: { 'K-1': { key: 'K-1', state: 'parked', park: { kind: 'question', question: 'which tier?', since } }, 'K-3': { key: 'K-3', state: 'parked', park: { kind: 'question', question: 'which plan?', since } } } }));
  const text = () => (existsSync(ledgerOf(ON)) ? readFileSync(ledgerOf(ON), 'utf8') : '');
  const before = text();
  lock(ledgerPaths(dirname(ON.queue)).lock);
  let d2, threw = null;
  try { d2 = await checkin({ ...opts, now: at('2026-10-29', '17:01') }); } catch (e) { threw = e.message; }
  unlock(ledgerPaths(dirname(ON.queue)).lock);
  t('with the other repo\'s ledger locked, the check-in is still sent, writes nothing past that lock, and says which asks were not recorded',
    threw === null && d2?.status === 'sent' && before !== '' && text() === before && d2?.ledger?.length === 1 && d2.ledger[0].startsWith("ask ledger: K-3's ask_raised, K-3's ask_presented could not be added to the ticket ledger"), true);

  // An answer through the digest goes to the repo holding the ticket, and is gated on that repo's ledger
  // lever, whatever the calling repo's is. answer.mjs runs queue.mjs from DESK_HOME's bin: this checkout's.
  const home = join(root, 'deskhome-ask');
  mkdirSync(home, { recursive: true });
  symlinkSync(BIN, join(home, 'bin'));
  const caller = (lever) => { const f = join(root, `caller-${lever}.md`); writeFileSync(f, `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/caller\` |\n${lever ? '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `ledger` |\n' : ''}`); return f; };
  const target = (slug, lever) => {
    mkdirSync(join(root, 'cfg', 'repos', slug), { recursive: true });
    writeFileSync(join(root, 'cfg', 'repos', slug, 'config.md'), `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/${slug}\` |\n${lever ? '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `ledger` |\n' : ''}`);
    const r = repo(slug, { 'W-1': { key: 'W-1', state: 'parked', park: { kind: 'question', question: 'which width?', since } } });
    queueDifference(r.queue, { seed: true });
    return r;
  };
  const kept = { DESK_HOME: process.env.DESK_HOME, DESK_CONFIG: process.env.DESK_CONFIG };
  process.env.DESK_HOME = home;
  const answered = (r, lever) => {
    process.env.DESK_CONFIG = caller(lever);
    const a = answer({ slug: r.slug, ticket: 'W-1', text: 'the wide one', dir, list: [r], bin: BIN, now: new Date('2026-10-29T18:00:00.000Z') });
    return `${a.ok} ${events(r).filter((e) => e.type === 'ask_answered').length}`;
  };
  const offThere = answered(target('acme__offthere', false), true);
  const onThere = answered(target('acme__onthere', true), false);
  const bare = repo('acme__noconfig', { 'W-1': { key: 'W-1', state: 'parked', park: { kind: 'question', question: 'which width?', since } } });
  queueDifference(bare.queue, { seed: true });
  const noConfig = answered(bare, true);
  for (const [k, v] of Object.entries(kept)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  t('a caller with the ledger on answering a ticket in a repo with it off records no ask there', offThere, 'true 0');
  t('a caller with the ledger off answering a ticket in a repo with it on records the ask there', onThere, 'true 1');
  t('a caller with the ledger on answering a ticket in a repo with no config records no ask there', noConfig, 'true 0');
}

// An ask its question-handling arm pushed as it was handed on is still listed, but not fresh: it sets
// off no second push. The same park with the lever off pushes as before.
{
  const QA = await import('../desk/bin/question-arms.mjs');
  const since = '2026-10-30T09:00:00.000Z';
  const park = (arm) => ({ key: 'U-1', state: 'parked', lane: 'C', park: { kind: 'question', question: 'which banner?', since }, ...(arm ? { levers: { set: ['question-handling'], values: { 'question-handling': arm }, at: since } } : {}) });
  const slot = async (r, d) => checkin({ times: DEFAULT_TIMES, now: at('2026-10-30', '17:01'), dir: d, list: [r], bin: BIN, self: r.slug, promote: () => null, checkJira: () => null });
  const pushedR = repo('acme__pushed', { 'U-1': park('one-at-a-time') });
  const q = JSON.parse(readFileSync(pushedR.queue, 'utf8'));
  const { handItems } = await import('../desk/bin/decider.mjs');
  handItems(pushedR.state, [{ item: { id: 'parked-U-1', ticket: 'U-1', kind: 'parked', text: 'which banner?', since }, why: 'test' }], at('2026-10-30', '10:00'));
  const sent = QA.duePushes(pushedR.state, q, { queue: pushedR.queue, slug: pushedR.slug, now: at('2026-10-30', '10:00') });
  QA.markPushed(pushedR.state, sent, { queue: pushedR.queue, now: at('2026-10-30', '10:00') });
  t('the ask was pushed as it was handed on', sent.length, 1);
  const pd = await slot(pushedR, join(root, 'digest-pushed'));
  t('an ask pushed already is still listed on the page', readFileSync(pd.page, 'utf8').includes('`U-1` (parked): which banner?'), true);
  t('but sets off no push of its own', `${pd.status} ${pd.questions} ${pd.push}`, 'sent 1 null');
  const offR = repo('acme__offarm', { 'U-1': park(null) });
  const od = await slot(offR, join(root, 'digest-offarm'));
  t('with the lever off, the same fresh park pushes as before', od.push?.key, 'digest:2026-10-30T17:00');
  // A park the digest raises first carries its question-handling arm, as one a hand-over raises would.
  const { queueDifference } = await import('../desk/bin/queue-ledger.mjs');
  mkdirSync(join(root, 'cfg', 'repos', 'acme__armed'), { recursive: true });
  writeFileSync(join(root, 'cfg', 'repos', 'acme__armed', 'config.md'), '## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `ledger` |\n');
  const armed = repo('acme__armed', { 'U-1': park('mixed') });
  queueDifference(armed.queue, { seed: true });
  await slot(armed, join(root, 'digest-armed'));
  const raisedEv = readFileSync(join(dirname(armed.queue), 'ledger', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.type === 'ask_raised');
  // Pushed, its register unwritten: the ledger's record of the push stands, and it pushes nothing.
  mkdirSync(join(root, 'cfg', 'repos', 'acme__unkept'), { recursive: true });
  writeFileSync(join(root, 'cfg', 'repos', 'acme__unkept', 'config.md'), '## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `ledger` |\n');
  const unkept = repo('acme__unkept', { 'U-1': park('one-at-a-time') });
  queueDifference(unkept.queue, { seed: true });
  const { recordAsks } = await import('../desk/bin/ask-ledger.mjs');
  recordAsks(unkept.queue, [{ step: 'presented', key: 'U-1', since, via: 'push', ref: 'ask:acme__unkept:x', notification: 'ask:acme__unkept:x' }], { on: true, now: at('2026-10-30', '10:00') });
  const ud = await slot(unkept, join(root, 'digest-unkept'));
  t('an ask the ledger records pushed, with no register, sets off no push either', `${ud.questions} ${ud.push}`, '1 null');
  t('an ask the digest raises first carries its arm and blocking flag', JSON.stringify([raisedEv?.data.arm, raisedEv?.data.blocking]), JSON.stringify(['mixed', true]));
}

// Each ask a page presents carries its share of the page's one push: 1 over the fresh parks, across
// every repo on the page, that no push presented; 0 for one pushed already, and 0 with no push sent.
{
  const { queueDifference } = await import('../desk/bin/queue-ledger.mjs');
  const { recordAsks } = await import('../desk/bin/ask-ledger.mjs');
  const since = '2026-10-31T09:00:00.000Z';
  const parked = (key, arm) => ({ key, state: 'parked', lane: 'C', park: { kind: 'question', question: `${key}: which banner?`, since }, levers: { set: [], values: { 'question-handling': arm }, at: since } });
  const ledgered = (slug, tickets, pushed = []) => {
    mkdirSync(join(root, 'cfg', 'repos', slug), { recursive: true });
    writeFileSync(join(root, 'cfg', 'repos', slug, 'config.md'), '## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `ledger` |\n');
    const r = repo(slug, Object.fromEntries(tickets.map((x) => [x.key, x])));
    queueDifference(r.queue, { seed: true });
    recordAsks(r.queue, pushed.map((key) => ({ step: 'presented', key, since, via: 'push', ref: `ask:${slug}:${key}`, notification: `ask:${slug}:${key}` })), { on: true, now: at('2026-10-31', '10:00') });
    return r;
  };
  const shares = (r) => readFileSync(join(dirname(r.queue), 'ledger', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((e) => e.type === 'ask_presented' && e.data.via === 'digest').map((e) => [e.key, e.data.share]).sort();
  const slotOf = async (list, d) => checkin({ times: DEFAULT_TIMES, now: at('2026-10-31', '17:01'), dir: join(root, d), list, bin: BIN, self: list[0].slug, promote: () => null, checkJira: () => null });
  const one = ledgered('acme__onepage', [parked('X-1', 'batched'), parked('Y-1', 'one-at-a-time'), parked('Z-1', 'one-at-a-time')], ['Y-1', 'Z-1']);
  const d1 = await slotOf([one], 'digest-onepage');
  t('a page listing a batched ask beside pushed ones: the batched ask carries the whole push, the pushed ones none', JSON.stringify([!!d1.push, shares(one)]), JSON.stringify([true, [['X-1', 1], ['Y-1', 0], ['Z-1', 0]]]));
  const two = [ledgered('acme__page-a', [parked('A-1', 'batched')]), ledgered('acme__page-b', [parked('B-1', 'batched')])];
  await slotOf(two, 'digest-twopage');
  t('asks of two repos on one page share its push between them', JSON.stringify(two.map(shares)), JSON.stringify([[['A-1', 0.5]], [['B-1', 0.5]]]));
  const quiet = ledgered('acme__nopush', [parked('Q-1', 'one-at-a-time')], ['Q-1']);
  const dq = await slotOf([quiet], 'digest-nopush');
  t('a page that sent no push gives its listings no share', JSON.stringify([dq.push, shares(quiet)]), JSON.stringify([null, [['Q-1', 0]]]));
}

// DS-1186 AC1: a base sync a fix try holds is shown from the first pass, and AC4 a stuck one points at
// its needs-you item.
{
  const failing = { since: '2026-11-28T15:02:00.000Z', base: 'feat/x', source: 'main', why: 'merging main into feat/x conflicts, nothing pushed. Conflicting files: a.ts. Conflict fix try 1 of 2 starts this pass in /wt', what: 'conflict fix', try: 1, of: 2, state: 'starting' };
  t('DS-1186 AC1 the digest shows the base as not syncing, with the try that is starting', baseSyncLine({}, { base_sync_failing: failing }),
    `feat/x has not synced with main since 2026-11-28 15:02: conflict fix try 1 of 2 is starting. Nothing to do: the base syncs once the try pushes. ${failing.why}`);
  t('DS-1186 AC4 a stuck sync is the person\'s, named with its item', baseSyncLine({}, { base_sync_failing: failing, base_sync_stuck: { since: failing.since, base: 'feat/x', source: 'main', why: 'still in conflict' } }),
    'feat/x has not synced with main since 2026-11-28 15:02, and it is yours: still in conflict (its base-sync item in /desk-needs-you)');
  t('DS-1762 a try that waits for used-up credit says so, not that nothing is to do', baseSyncLine({}, { base_sync_failing: { ...failing, state: 'running' }, base_fix: { running: 's', usage_paused: { type: 'credit:vercel-token-pass', resets_at: null } } }),
    `feat/x has not synced with main since 2026-11-28 15:02: conflict fix try 1 of 2 waits: the Token Pass credit limit is reached. ${failing.why}`);
  t('DS-1186 AC5 a base that syncs has no line', baseSyncLine({}, { tickets: {} }), null);
  t('DS-1186 AC1 desk-q says the same in its note', baseFailingText(failing, '15:02'), 'feat/x has not synced with main since 15:02: conflict fix try 1 of 2 is starting. Nothing to do: the base syncs once the try pushes.');
}

// DS-1493 AC3: a repo whose levers have stayed pinned with no trial for 7 days is named once, with the
// setting that starts trials; a repo on auto never is.
{
  const cfg = join(root, 'cfg-1493');
  const conf = (levers) => `# desk config\n\n## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/x\` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | \`none\` | ${levers} |\n`;
  const pinned = join(cfg, 'repos', A.slug, 'config.md');
  mkdirSync(dirname(pinned), { recursive: true });
  writeFileSync(pinned, conf('`progress-budget`'));
  mkdirSync(join(cfg, 'repos', B.slug), { recursive: true });
  writeFileSync(join(cfg, 'repos', B.slug, 'config.md'), conf('`auto` `progress-budget`'));
  const changes = () => [{ kind: 'config', at: '2026-12-02T09:00:00.000Z', row: '§3b Phase 0 levers', from: ['none'], to: ['progress-budget'] }];
  const run = (now, seen, ch = changes) => idleLevers({ list, seen, now: new Date(now), configRoot: cfg, changes: ch });
  const six = run('2026-12-08T09:00:00.000Z', {});
  t('DS-1493 AC3 six days pinned: nothing yet', six.lines.length, 0);
  const seven = run('2026-12-09T09:00:00.000Z', six.seen);
  const name = shownNames([A.slug, B.slug])[0];
  t('DS-1493 AC3 seven days pinned with no trial: said, with the setting and its row', seven.lines.map((l) => l.line).join(' | '),
    `${name} has had progress-budget on by hand with no lever trial since 2026-12-02: trials start once its Phase 0 levers row (config §3b) names auto, at ${pinned}:11`);
  t('DS-1493 AC3 listed under Levers, not counted as a lever change', seven.lines.map((l) => `${l.slug} ${l.open}`).join(), 'null false');
  t('DS-1493 AC3 said once', run('2026-12-10T09:00:00.000Z', seven.seen).lines.length, 0);
  t('DS-1493 AC3 a repo on auto is never named', Object.keys(seven.seen).join(), A.slug);
  writeFileSync(pinned, conf('`progress-budget` `codex`'));
  t('DS-1493 AC3 a changed row is counted afresh', JSON.stringify(run('2026-12-10T09:00:00.000Z', seven.seen, () => []).seen[A.slug]), '{"row":"progress-budget codex","since":"2026-12-10T09:00:00.000Z","said":false}');
}

rmSync(root, { recursive: true, force: true });
t('cleaned up', existsSync(root), false);
if (fails) { console.log(`${fails} failed`); process.exit(1); }
