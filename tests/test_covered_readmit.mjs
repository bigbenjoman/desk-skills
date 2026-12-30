// suite: covered readmit (a ticket refused as already covered, admitted again once its question is answered build or narrow, or dropped)
// layer: L1
// covers: desk/bin/intake.mjs desk/bin/covered.mjs
// intake.mjs coveredAnswers and readmitCovered against a scratch state folder's asks.json, with the
// Jira read and the admit stubbed (DS-1406 AC3); a drop acted on and left out (DS-1542), or overtaken.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addAsk, answerAsk } from '../desk/bin/asks.mjs';
import { askCovered, closeMerged, dropComment, dropCovered, droppedWhy, DROP_LABEL, READMIT_FILE, READMIT_WINDOW_MS } from '../desk/bin/covered.mjs';
import { coveredAnswers, coveredDrops, readmitCovered } from '../desk/bin/intake.mjs';
import { leftOut } from '../desk/bin/candidates.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const NOW = Date.parse('2026-12-05T17:35:00Z');
const over = { path: 'desk/bin/pass.mjs', share: '3 of 4 criteria' };
// A drop with nothing to overtake it: unedited since the answer, in no queue and with no PR.
const quiet = { updatedOf: () => '2026-12-05T17:34:00.000+0000', queuesOf: () => [], prsOf: () => [], close: () => ({ did: null, line: 'left open' }) };
const admitted = (key) => ({ ran: true, lines: [`admitted ${key} behind the queue`], admitted: [key], refused: [], limited: [] });
const refused = (key, why) => ({ ran: true, lines: [`not admitted ${key}: ${why}`], admitted: [], refused: [key], limited: [] });

// build: admitted at the next tick, once.
{
  const S = scratch('covered-readmit-');
  const { id } = askCovered(S, 'DS-1387', over, NOW - 60_000);
  t('an unanswered question waits on the person', coveredAnswers(S, NOW), []);
  answerAsk(S, id, { chose: 'build', at: NOW });
  t('AC3 a build answer is pending', coveredAnswers(S, NOW + 1).map((a) => [a.key, a.chose]), [['DS-1387', 'build']]);
  const admits = [];
  const r = await readmitCovered(S, { now: NOW + 1, updatedOf: () => { throw new Error('build reads no Jira'); }, admit: (k) => { admits.push(k); return admitted(k); } });
  t('AC3 build admits it again with no /desk-admit', admits, ['DS-1387']);
  t('AC3 the tick says so', r.lines, ['intake: DS-1387 answered build on its already-covered question: admitted DS-1387 behind the queue']);
  t('AC3 it is recorded, so it is acted on once', [coveredAnswers(S, NOW + 2), JSON.parse(readFileSync(join(S, READMIT_FILE), 'utf8')).done[id].admitted], [[], true]);
}

// DS-2104: a refused --approved-lane-c admit is made again with the flag; any other is not.
{
  const S = scratch('covered-readmit-');
  for (const [key, opts] of [['DS-1', { approvedLaneC: true }], ['DS-2', {}]]) answerAsk(S, askCovered(S, key, over, NOW - 60_000, opts).id, { chose: 'build', at: NOW });
  const admits = [];
  await readmitCovered(S, { now: NOW + 1, admit: (k, opts) => { admits.push([k, opts.approvedLaneC]); return admitted(k); } });
  t('DS-2104 the answer admits it with the flag its first admit carried', admits, [['DS-1', true], ['DS-2', false]]);
}

// narrow: admitted only once the ticket was edited after the answer.
{
  const S = scratch('covered-readmit-');
  const { id } = askCovered(S, 'DS-1387', over, NOW - 60_000);
  answerAsk(S, id, { chose: 'narrow', at: NOW });
  const admits = [];
  const admit = (k) => { admits.push(k); return refused(k, 'already covered by desk/bin/pass.mjs: 2 of 3 criteria'); };
  await readmitCovered(S, { now: NOW + 60_000, updatedOf: () => new Date(NOW - 120_000).toISOString(), admit });
  t('AC3 narrow waits while the ticket is unedited since the answer', [admits, coveredAnswers(S, NOW + 60_000).length], [[], 1]);
  await readmitCovered(S, { now: NOW + 60_000, updatedOf: () => null, admit });
  t('AC3 narrow waits while Jira cannot be read', admits, []);
  const r = await readmitCovered(S, { now: NOW + 120_000, updatedOf: () => new Date(NOW + 90_000).toISOString(), admit });
  t('AC3 narrow admits it again once its criteria were edited after the answer', admits, ['DS-1387']);
  t('AC3 a refusal again is said and recorded; its own question is intake\'s', [r.lines[0].endsWith('not admitted DS-1387: already covered by desk/bin/pass.mjs: 2 of 3 criteria'), coveredAnswers(S, NOW + 120_000)], [true, []]);
}

// narrow, where the ticket's `updated` moved after the question but before the answer (desk's own writes
// in the call that asked: a filled size, an assignee; or an edit the person made first): not the
// answer's edit, so it waits for an edit after the answer (DS-1406 triage: measured from the answer).
{
  const S = scratch('covered-readmit-');
  const { id } = askCovered(S, 'DS-1388', over, NOW - 60_000);
  answerAsk(S, id, { chose: 'narrow', at: NOW });
  const admits = [];
  const admit = (k) => { admits.push(k); return admitted(k); };
  await readmitCovered(S, { now: NOW + 1, updatedOf: () => new Date(NOW - 30_000).toISOString(), admit });
  t('AC3 narrow does not readmit on a write between the question and the answer', admits, []);
  await readmitCovered(S, { now: NOW + 1, updatedOf: () => new Date(NOW).toISOString(), admit });
  t('AC3 nor on one at the answer\'s own time', admits, []);
  await readmitCovered(S, { now: NOW + 60_000, updatedOf: () => new Date(NOW + 30_000).toISOString(), admit });
  t('AC3 an edit after the answer readmits it', admits, ['DS-1388']);
}

// The question tells the person the order that readmits: answer narrow, then edit.
{
  const S = scratch('covered-readmit-');
  const { ask: { text } } = askCovered(S, 'DS-1390', over, NOW);
  t('the covered question says to answer narrow, then edit the ticket', text.includes('answer narrow, then edit the ticket'), true);
}

// A busy intake or a usage limit settles nothing: tried again; drop and other asks are not acted on.
{
  const S = scratch('covered-readmit-');
  const { id } = askCovered(S, 'DS-1', over, NOW - 60_000);
  answerAsk(S, id, { chose: 'build', at: NOW });
  await readmitCovered(S, { now: NOW + 1, admit: () => ({ ran: false, lines: ['intake: another intake holds the lock'] }) });
  t('AC3 a busy intake leaves it pending', coveredAnswers(S, NOW + 2).length, 1);
  await readmitCovered(S, { now: NOW + 1, admit: (k) => ({ ...refused(k, 'a usage limit stopped its triage'), limited: [k] }) });
  t('AC3 a usage limit leaves it pending', coveredAnswers(S, NOW + 2).length, 1);
  t('answers older than the window are left to the person', coveredAnswers(S, NOW + READMIT_WINDOW_MS + 1), []);
  const d = askCovered(S, 'DS-2', over, NOW);
  answerAsk(S, d.id, { chose: 'drop', at: NOW });
  const o = addAsk(S, 'DS-3 is already covered elsewhere, by hand', NOW, { choice: { options: ['build', 'drop'] } });
  answerAsk(S, o.id, { chose: 'build', at: NOW });
  t('a drop answer, or an ask with no ticket, is not admitted', coveredAnswers(S, NOW + 2).map((a) => a.key), ['DS-1']);
}

// DS-1542: a drop is acted on once, and the ticket is left out until it is edited.
{
  const S = scratch('covered-drop-');
  const { id } = askCovered(S, 'DS-1536', over, NOW - 60_000);
  t('AC1 before the answer, nothing is dropped', droppedWhy(S, 'DS-1536'), null);
  answerAsk(S, id, { chose: 'drop', at: NOW });
  t('AC2 a drop answer is pending', [coveredDrops(S, NOW + 1).map((a) => [a.key, a.finding]), coveredAnswers(S, NOW + 1)], [[['DS-1536', 'already covered by desk/bin/pass.mjs: 3 of 4 criteria']], []]);
  t('AC1 an answered drop not yet acted on is left out already', droppedWhy(S, 'DS-1536', { updatedOf: () => null }).startsWith('dropped as already covered by desk/bin/pass.mjs: 3 of 4 criteria on 2026-12-05'), true);
  const drops = [];
  const r = await readmitCovered(S, { ...quiet, now: NOW + 1, clock: () => NOW + 30_000, admit: () => { throw new Error('a drop admits nothing'); }, drop: (k, f) => { drops.push([k, f]); return { did: 'closed', line: `${k} moved to Won't Do, with a comment quoting the finding` }; } });
  t('AC2 readmit acts on the drop with the finding', drops, [['DS-1536', 'already covered by desk/bin/pass.mjs: 3 of 4 criteria']]);
  t('AC2 the tick says so', r.lines, ["intake: DS-1536 answered drop on its already-covered question: DS-1536 moved to Won't Do, with a comment quoting the finding"]);
  const rec = JSON.parse(readFileSync(join(S, READMIT_FILE), 'utf8')).done[id];
  t('AC2 it is recorded at the time it was acted on, so once', [coveredDrops(S, NOW + 2), rec.chose, rec.at, rec.jira], [[], 'drop', new Date(NOW + 30_000).toISOString(), 'closed']);
  await readmitCovered(S, { now: NOW + 2, drop: () => { throw new Error('acted on twice'); } });
  t('AC1 unedited since, it is left out, naming the drop', droppedWhy(S, 'DS-1536', { updatedOf: () => '2026-12-05T17:35:40.000+0000' }), 'dropped as already covered by desk/bin/pass.mjs: 3 of 4 criteria on 2026-12-05: edit the ticket to have it triaged again');
  t('AC3 edited after the drop, it may be triaged again', droppedWhy(S, 'DS-1536', { updatedOf: () => '2026-12-05T18:00:00.000+0000' }), null);
  t('AC3 its label does not hold an edited ticket back', droppedWhy(S, 'DS-1536', { labels: [DROP_LABEL], updatedOf: () => '2026-12-05T18:00:00.000+0000' }), null);
  const again = askCovered(S, 'DS-1536', over, NOW + 3_600_000);
  answerAsk(S, again.id, { chose: 'build', at: NOW + 3_600_000 });
  t('AC3 a later build answer outranks the drop', droppedWhy(S, 'DS-1536'), null);
  t('another ticket is not dropped', droppedWhy(S, 'DS-9'), null);
  t('AC2 with desk\'s state reset, the label alone leaves it out', droppedWhy(scratch('covered-drop-'), 'DS-1536', { labels: ['x', DROP_LABEL] }), `dropped as already covered (label ${DROP_LABEL}): remove the label to have it triaged again`);
}

// DS-1542: dropCovered under config §3, against a stubbed desk-jira.
{
  const jira = ({ assignee = 'me', transitions = '', comments = '' } = {}) => {
    const calls = [];
    const run = (cmd, args) => {
      calls.push(args.join(' '));
      if (args[0] === 'get') return { ok: true, out: JSON.stringify({ key: args[1], fields: { assignee: assignee ? { accountId: assignee } : null } }), err: '' };
      if (args[0] === 'transitions') return { ok: true, out: transitions, err: '' };
      if (args[0] === 'comments') return { ok: true, out: comments, err: '' };
      return { ok: true, out: 'ok', err: '' };
    };
    return { calls, run };
  };
  const yes = (keys) => (k) => (keys.includes(k) ? 'yes' : 'no');
  const finding = 'already covered by desk/bin/pass.mjs: 3 of 4 criteria';
  const ts = "11\tStart\t-> In Progress\n21\tWon't do it\t-> Won't Do\n31\tFinish\t-> Done\n";
  let j = jira({ transitions: ts });
  let r = dropCovered('DS-1', finding, { perm: yes(['jira-close', 'jira-comment']), run: j.run, done: 'Done', person: 'me' });
  t('AC2 granted, it comments quoting the finding and moves to the won\'t-do state', [r.did, j.calls.filter((c) => /^(comment|transition) /.test(c))], ['closed', [`comment DS-1 ${dropComment('DS-1', finding)}`, 'transition DS-1 21']]);
  t('AC2 the comment quotes the finding', dropComment('DS-1', finding).includes(finding), true);
  j = jira({ transitions: "11\tStart\t-> In Progress\n31\tFinish\t-> Done\n", comments: '(DS-1/desk-covered-drop)' });
  r = dropCovered('DS-1', finding, { perm: yes(['jira-close', 'jira-comment']), run: j.run, done: 'Done', person: 'me' });
  t('AC2 with no won\'t-do state it moves to Done, commenting once', [r.did, r.line, j.calls.filter((c) => /^(comment|transition) /.test(c))], ['closed', 'DS-1 moved to Done, with a comment quoting the finding', ['transition DS-1 31']]);
  j = jira({ transitions: ts });
  r = dropCovered('DS-1', finding, { perm: yes(['jira-edit', 'jira-comment']), run: j.run, done: 'Done', person: 'me' });
  t('AC2 where it may not close it, it labels it', [r.did, j.calls.slice(1)], ['labelled', [`labels DS-1 add ${DROP_LABEL}`]]);
  j = jira({ assignee: 'someone-else', transitions: ts });
  r = dropCovered('DS-1', finding, { perm: yes(['jira-close', 'jira-comment', 'jira-edit']), run: j.run, done: 'Done', person: 'me' });
  t('another person\'s ticket is left alone without jira-others', [r.did, j.calls.slice(1)], [null, []]);
  j = jira({ transitions: ts });
  r = dropCovered('DS-1', finding, { perm: yes([]), run: j.run, done: 'Done', person: 'me' });
  t('with no grant, Jira is not written and the line says the state keeps it', [r.did, j.calls.slice(1), r.line.endsWith("desk's state keeps the drop"), r.retry], [null, [], true, undefined]);
  j = jira({ assignee: 'someone-else', transitions: ts });
  r = dropCovered('DS-1', finding, { perm: yes(['jira-others', 'jira-edit']), run: j.run, done: 'Done', person: 'me' });
  t('AC2 another person\'s ticket is labelled where jira-others and jira-edit allow', [r.did, j.calls.slice(1)], ['labelled', [`labels DS-1 add ${DROP_LABEL}`]]);
  j = jira({ assignee: 'someone-else', transitions: ts });
  r = dropCovered('DS-1', finding, { perm: yes(['jira-close', 'jira-comment', 'jira-edit']), run: j.run, done: 'Done', person: null });
  t('with the person unresolved, an assigned ticket is not taken as theirs', [r.did, j.calls.slice(1)], [null, []]);
  const failing = (op) => { const f = jira({ transitions: ts }); return { calls: f.calls, run: (cmd, args) => (args[0] === op ? (f.calls.push(args.join(' ')), { ok: false, out: '', err: 'HTTP 503' }) : f.run(cmd, args)) }; };
  for (const op of ['get', 'transitions', 'comments', 'comment', 'transition']) {
    r = dropCovered('DS-1', finding, { perm: yes(['jira-close', 'jira-comment']), run: failing(op).run, done: 'Done', person: 'me' });
    t(`a failed ${op} call is retried at a later tick`, [r.did, r.retry, r.line.includes('HTTP 503')], [null, true, true]);
  }
  r = dropCovered('DS-1', finding, { perm: yes(['jira-edit']), run: failing('labels').run, done: 'Done', person: 'me' });
  t('a failed label is retried at a later tick', [r.did, r.retry], [null, true]);

  // closeMerged: a ticket in no queue, closed on its merged PR as a pass closes one.
  const landed = { number: 6, baseRefName: 'main', mergeCommit: { oid: 'abc1234' } };
  const moving = ({ status = 'To Do', category = 'new', assignee = 'me', comments = '' } = {}) => {
    const calls = [];
    let now = status;
    const run = (cmd, args) => {
      calls.push(args.join(' '));
      if (args[0] === 'get') return { ok: true, out: JSON.stringify({ key: args[1], fields: { assignee: { accountId: assignee }, status: { name: now, statusCategory: { key: category } } } }), err: '' };
      if (args[0] === 'transitions') return { ok: true, out: ts, err: '' };
      if (args[0] === 'comments') return { ok: true, out: comments, err: '' };
      if (args[0] === 'transition') now = 'Done';
      return { ok: true, out: '', err: '' };
    };
    return { calls, run, writes: () => calls.filter((c) => /^(comment|transition) /.test(c)) };
  };
  const conf = (over = {}) => (id) => ({ 'done-state': 'Done', 'done-when': 'merge', 'default-branch': 'main', ...over })[id] ?? null;
  const granted = yes(['jira-close-own-merged', 'jira-comment']);
  const closeIt = (m, pr = landed, opts = {}) => closeMerged('DS-1', pr, { perm: granted, run: m.run, conf: conf(), repo: 'o/r', person: 'me', ...opts });
  const body = 'PR #6 merged: https://github.com/o/r/pull/6, merge commit abc1234. Moved to Done. (DS-1/desk-autopilot merged PR #6)';
  let m = moving();
  r = closeIt(m);
  t('AC2 a merged PR closes its ticket with its own comment, never the drop\'s', [r.did, r.retry, m.writes()], ['closed', undefined, [`comment DS-1 ${body}`, 'transition DS-1 31']]);
  for (const [name, mk, pr, opts] of [
    ['already in a done state', { status: "Won't Do", category: 'done' }, landed, {}],
    ['another person\'s', { assignee: 'someone-else' }, landed, {}],
    ['whose PR merged off the default branch', {}, { ...landed, baseRefName: 'epic/x' }, {}],
    ['with Done when unread', {}, landed, { conf: (id) => { if (id === 'done-when') throw new Error('unread'); return conf()(id); } }],
  ]) {
    m = moving(mk);
    r = closeIt(m, pr, opts);
    t(`AC2 a ticket ${name} is left as it is`, [r.did, r.retry, m.writes()], [null, undefined, []]);
  }
  const asked = [];
  m = moving();
  r = closeIt(m, landed, { perm: yes([]), ask: (text) => asked.push(text) });
  t('AC2 without the grant the move goes on needs-you', [r.did, r.retry, m.writes(), asked.length], [null, undefined, [], 1]);
  for (const op of ['get', 'transitions', 'comments', 'comment', 'transition']) {
    m = moving();
    r = closeIt({ run: (cmd, args) => (args[0] === op ? { ok: false, out: '', err: 'HTTP 503' } : m.run(cmd, args)) });
    t(`AC2 a failed ${op} call closing on the PR is retried`, [r.did, r.retry, r.line.includes('HTTP 503')], [null, true, true]);
  }
}

// A drop whose Jira call failed stays pending, timed from its last try, until one succeeds.
{
  const S = scratch('covered-drop-retry-');
  const { id } = askCovered(S, 'DS-77', over, NOW - 60_000);
  answerAsk(S, id, { chose: 'drop', at: NOW });
  await readmitCovered(S, { ...quiet, now: NOW + 1, clock: () => NOW + 300_000, drop: (k) => ({ did: null, retry: true, line: `${k} not moved to Won't Do (HTTP 503); desk's state keeps the drop` }) });
  t('a failed drop is still pending', coveredDrops(S, NOW + 2).map((a) => a.key), ['DS-77']);
  t('a failed drop still leaves the ticket out, its own comment not read as an edit', droppedWhy(S, 'DS-77', { updatedOf: () => '2026-12-05T17:39:50.000+0000' }) !== null, true);
  const tries = [];
  await readmitCovered(S, { ...quiet, now: NOW + 3, clock: () => NOW + 400_000, updatedOf: () => '2026-12-05T17:39:50.000+0000', drop: (k) => { tries.push(k); return { did: 'closed', line: `${k} moved to Won't Do` }; } });
  const rec = JSON.parse(readFileSync(join(S, READMIT_FILE), 'utf8')).done[id];
  t('the next tick tries again, and a success ends it', [tries, coveredDrops(S, NOW + 4), rec.jira, rec.retry, rec.tries], [['DS-77'], [], 'closed', undefined, 2]);
}

// A failing drop is tried at most three times, and not again once the person edits the ticket.
{
  const fail = (k) => ({ did: null, retry: true, line: `${k} not moved to Won't Do (HTTP 503); desk's state keeps the drop` });
  const S = scratch('covered-drop-retry-');
  const { id } = askCovered(S, 'DS-78', over, NOW - 60_000);
  answerAsk(S, id, { chose: 'drop', at: NOW });
  let r;
  for (let n = 1; n <= 3; n++) r = await readmitCovered(S, { ...quiet, now: NOW + n, clock: () => NOW + n * 1000, drop: fail });
  const rec = JSON.parse(readFileSync(join(S, READMIT_FILE), 'utf8')).done[id];
  t('after three failed tries it is not retried, and says so', [coveredDrops(S, NOW + 4), rec.tries, rec.retry, r.lines[0].endsWith('not retried after 3 tries')], [[], 3, undefined, true]);
  t('desk\'s state still keeps the drop', droppedWhy(S, 'DS-78') !== null, true);

  const E2 = scratch('covered-drop-retry-');
  const ask = askCovered(E2, 'DS-79', over, NOW - 60_000);
  answerAsk(E2, ask.id, { chose: 'drop', at: NOW });
  await readmitCovered(E2, { ...quiet, now: NOW + 1, clock: () => NOW + 60_000, drop: fail });
  const edited = '2026-12-05T17:45:00.000+0000';
  const calls = [];
  const e = await readmitCovered(E2, { ...quiet, now: NOW + 2, updatedOf: () => edited, drop: (k) => { calls.push(k); return fail(k); } });
  t('AC3 edited since the last try, the drop is not retried', [calls, coveredDrops(E2, NOW + 3), e.lines], [[], [], ['intake: DS-79 answered drop on its already-covered question: DS-79 was edited since desk last tried Jira, so the drop is not retried']]);
  t('AC3 and the edited ticket may be triaged again', droppedWhy(E2, 'DS-79', { updatedOf: () => edited }), null);
}

// DS-1542 AC1: candidates.mjs leaves a dropped ticket out, naming the drop.
{
  const issue = { key: 'DS-1536', fields: { issuetype: { name: 'Bug' }, summary: 'a bug' } };
  t('AC1 candidates leave a dropped ticket out, naming the drop', leftOut(issue, { dropped: (i) => (i.key === 'DS-1536' ? 'dropped as already covered by x: 1 of 1 y on 2026-12-10: edit the ticket to have it triaged again' : null) }), 'dropped as already covered by x: 1 of 1 y on 2026-12-10: edit the ticket to have it triaged again');
  t('AC1 one not dropped is offered as before', leftOut(issue, { dropped: () => null }), null);
}

// A drop the ticket has moved past is recorded as superseded, with nothing written to Jira.
{
  const ANSWER = NOW, HOUR = 3_600_000, LATER = NOW + 48 * HOUR;
  const at = (ms) => new Date(ms).toISOString();
  const dropped = (key) => { const S = scratch('covered-overtaken-'); const { id } = askCovered(S, key, over, NOW - 60_000); answerAsk(S, id, { chose: 'drop', at: ANSWER }); return { S, id }; };
  const rec = ({ S, id }) => JSON.parse(readFileSync(join(S, READMIT_FILE), 'utf8')).done[id];
  const tick = async (w, opts) => { const drops = []; const r = await readmitCovered(w.S, { ...quiet, now: LATER, clock: () => LATER, drop: (k) => { drops.push(k); return { did: 'closed', line: `${k} closed` }; }, ...opts }); return { drops, line: r.lines[0] }; };
  const admittedIn = (S, key, ms) => writeFileSync(join(S, 'intake.json'), JSON.stringify({ tickets: { [key]: { at: at(ms), outcome: 'admitted' } } }));
  const pr = (number, state, ms) => ({ number, state, createdAt: at(ms) });
  const readmitted = () => [{ tickets: { 'SV-1682': { added_at: at(ANSWER + 30 * HOUR) } } }];

  // Dropped, then edited and admitted again, then a PR opened, before any tick acted on the drop.
  let w = dropped('SV-1682');
  admittedIn(w.S, 'SV-1682', ANSWER + 30 * HOUR);
  let r = await tick(w, { updatedOf: () => at(ANSWER + 40 * HOUR), queuesOf: readmitted, prsOf: () => [pr(4418, 'OPEN', ANSWER + 40 * HOUR)] });
  t('AC3 SV-1682: no comment and no transition come from the drop', r.drops, []);
  t('AC3 and it is recorded as superseded, saying why', [r.line, rec(w).superseded, rec(w).jira, coveredDrops(w.S, LATER)], ['intake: SV-1682 answered drop on its already-covered question: SV-1682 was edited since the answer, so the drop is not acted on', 'was edited since the answer', null, []]);
  t('AC1 a superseded drop does not leave the ticket out', droppedWhy(w.S, 'SV-1682', { updatedOf: () => null }), null);

  for (const [name, opts, why] of [
    ['admitted to a queue again', { queuesOf: readmitted }, 'was admitted again since the answer'],
    ['got a PR that merged', { prsOf: () => [pr(7, 'MERGED', ANSWER + HOUR)] }, 'got PR #7 (merged) since the answer'],
    ['got a PR that was closed', { prsOf: () => [pr(7, 'CLOSED', ANSWER + HOUR)] }, 'got PR #7 (closed) since the answer'],
  ]) {
    w = dropped('SV-1682');
    r = await tick(w, opts);
    t(`AC1 ${name}, the drop is superseded`, [r.drops, rec(w).superseded], [[], why]);
  }
  w = dropped('DS-5');
  admittedIn(w.S, 'DS-5', ANSWER + HOUR);
  r = await tick(w, {});
  t('AC1 on the register as admitted since, the drop is superseded', [r.drops, rec(w).superseded], [[], 'was admitted again since the answer']);
  w = dropped('DS-5');
  admittedIn(w.S, 'DS-5', ANSWER - HOUR);
  r = await tick(w, { queuesOf: () => [{ tickets: { 'DS-5': { added_at: at(ANSWER - HOUR) } } }], prsOf: () => [pr(6, 'CLOSED', ANSWER - HOUR)] });
  t('admitted, and its PR closed, before the answer, the drop is acted on', [r.drops, rec(w).jira], [['DS-5'], 'closed']);
  w = dropped('DS-5');
  const again = askCovered(w.S, 'DS-5', over, ANSWER + HOUR);
  answerAsk(w.S, again.id, { chose: 'build', at: ANSWER + HOUR });
  r = await tick(w, { admit: admitted });
  t('AC1 answered build since, the drop is superseded', [r.drops, rec(w).superseded], [[], 'was answered build since']);

  for (const state of ['OPEN', 'MERGED']) {
    w = dropped('DS-5');
    r = await tick(w, { prsOf: () => [pr(6, state, ANSWER - HOUR)] });
    t(`AC2 with a PR ${state} from before the answer, the drop does not close it, and it stays out of triage`, [r.drops, rec(w).held, droppedWhy(w.S, 'DS-5') !== null], [[], `has PR #6 (${state.toLowerCase()})`, true]);
  }
  const closes = [];
  const close = (k, p) => { closes.push([k, p.number]); return { did: 'closed', line: `${k} moved to Done` }; };
  for (const [name, ms, why] of [['before', ANSWER - HOUR, 'has PR #6 (merged)'], ['after', ANSWER + HOUR, 'got PR #6 (merged) since the answer']]) {
    w = dropped('DS-5');
    r = await tick(w, { close, prsOf: () => [pr(6, 'MERGED', ms)] });
    t(`AC2 a PR merged ${name} the answer closes the ticket, not the drop`, [r.drops, closes.splice(0), r.line, rec(w).jira], [[], [['DS-5', 6]], `intake: DS-5 answered drop on its already-covered question: DS-5 ${why}, so the drop is not acted on; DS-5 moved to Done`, 'closed']);
  }
  for (const [name, opts] of [
    ['another PR still open', { prsOf: () => [pr(6, 'MERGED', ANSWER - HOUR), pr(8, 'OPEN', ANSWER - HOUR)] }],
    ['the ticket in a queue, whose pass closes it', { prsOf: () => [pr(6, 'MERGED', ANSWER - HOUR)], queuesOf: () => [{ tickets: { 'DS-5': {} } }] }],
    ['the ticket edited since', { prsOf: () => [pr(6, 'MERGED', ANSWER - HOUR)], updatedOf: () => at(ANSWER + HOUR) }],
    ['its last edit unread', { prsOf: () => [pr(6, 'MERGED', ANSWER - HOUR)], updatedOf: () => null }],
  ]) {
    w = dropped('DS-5');
    r = await tick(w, { close, ...opts });
    t(`AC2 with ${name}, the tick closes nothing`, [r.drops, closes.splice(0)], [[], []]);
  }
  w = dropped('DS-5');
  await tick(w, { close: () => ({ did: null, retry: true, line: 'DS-5 not closed (HTTP 503)' }), prsOf: () => [pr(6, 'MERGED', ANSWER - HOUR)] });
  t('AC2 a close that failed is tried again', coveredDrops(w.S, LATER).map((a) => a.key), ['DS-5']);

  for (const [name, opts] of [['GitHub',{ prsOf: () => null }], ['a queue', { queuesOf: () => { throw new Error('bad JSON'); } }]]) {
    w = dropped('DS-5');
    r = await tick(w, opts);
    t(`AC2 with ${name} unread, the drop waits for a later tick`, [r.drops, coveredDrops(w.S, LATER).map((a) => a.key), r.line.endsWith('; the next tick tries again')], [[], ['DS-5'], true]);
  }
  w = dropped('DS-5');
  r = await tick(w, { updatedOf: () => null });
  const next = await tick(w, { now: LATER + 1, updatedOf: () => at(ANSWER + HOUR) });
  t('AC1 an edit a try could not read still supersedes the drop at the next', [r.drops, next.drops, typeof rec(w).superseded], [[], [], 'string']);
}

process.exit(fails ? 1 : 0);
