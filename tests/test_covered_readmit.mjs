// suite: covered readmit (a ticket refused as already covered, admitted again once its question is answered build or narrow)
// layer: L1
// covers: desk/bin/intake.mjs
// intake.mjs coveredAnswers and readmitCovered against a scratch state folder's asks.json, with the
// Jira read and the admit stubbed (DS-1406 AC3).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addAsk, answerAsk } from '../desk/bin/asks.mjs';
import { askCovered } from '../desk/bin/covered.mjs';
import { coveredAnswers, noteCoveredAsked, readmitCovered, ASKED_FILE, READMIT_FILE, READMIT_WINDOW_MS } from '../desk/bin/intake.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const NOW = Date.parse('2026-12-05T17:35:00Z');
const over = { path: 'desk/bin/pass.mjs', share: '3 of 4 criteria' };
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

// narrow: admitted only once the ticket was edited after the answer.
{
  const S = scratch('covered-readmit-');
  const { id } = askCovered(S, 'DS-1387', over, NOW - 60_000);
  answerAsk(S, id, { chose: 'narrow', at: NOW });
  const admits = [];
  const admit = (k) => { admits.push(k); return refused(k, 'already covered by desk/bin/pass.mjs: 2 of 3 criteria'); };
  await readmitCovered(S, { now: NOW + 60_000, updatedOf: () => new Date(NOW - 120_000).toISOString(), admit });
  t('AC3 narrow waits while the ticket is unedited since the question was asked', [admits, coveredAnswers(S, NOW + 60_000).length], [[], 1]);
  await readmitCovered(S, { now: NOW + 60_000, updatedOf: () => null, admit });
  t('AC3 narrow waits while Jira cannot be read', admits, []);
  const r = await readmitCovered(S, { now: NOW + 120_000, updatedOf: () => new Date(NOW + 90_000).toISOString(), admit });
  t('AC3 narrow admits it again once its criteria were edited after the answer', admits, ['DS-1387']);
  t('AC3 a refusal again is said and recorded; its own question is intake\'s', [r.lines[0].endsWith('not admitted DS-1387: already covered by desk/bin/pass.mjs: 2 of 3 criteria'), coveredAnswers(S, NOW + 120_000)], [true, []]);
}

// narrow, with the criteria edited before the answer was given: admitted at the next tick.
{
  const S = scratch('covered-readmit-');
  const { id } = askCovered(S, 'DS-1388', over, NOW - 60_000);
  answerAsk(S, id, { chose: 'narrow', at: NOW });
  const admits = [];
  await readmitCovered(S, { now: NOW + 1, updatedOf: () => new Date(NOW - 30_000).toISOString(), admit: (k) => { admits.push(k); return admitted(k); } });
  t('AC3 narrow admits it once its criteria were edited after the question, even before the answer', admits, ['DS-1388']);
}

// narrow, where desk's own writes in the call that asked (a filled size, an assignee) moved the ticket's
// `updated` past the ask's time: the baseline recorded as that call ended holds until a real edit.
{
  const S = scratch('covered-readmit-');
  const { id } = askCovered(S, 'DS-1389', over, NOW - 60_000);
  const deskWrote = new Date(NOW - 50_000).toISOString();
  noteCoveredAsked(S, { updatedOf: () => deskWrote });
  t('the baseline is the ticket\'s updated as the asking call ended', JSON.parse(readFileSync(join(S, ASKED_FILE), 'utf8')).updated[id], deskWrote);
  noteCoveredAsked(S, { updatedOf: () => { throw new Error('read once per ask'); } });
  answerAsk(S, id, { chose: 'narrow', at: NOW });
  const admits = [];
  const admit = (k) => { admits.push(k); return admitted(k); };
  await readmitCovered(S, { now: NOW + 1, updatedOf: () => deskWrote, admit });
  t('AC3 narrow does not readmit on desk\'s own write after the ask', admits, []);
  await readmitCovered(S, { now: NOW + 2, updatedOf: () => new Date(NOW - 40_000).toISOString(), admit });
  t('AC3 an edit after that baseline readmits it, even before the answer', admits, ['DS-1389']);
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

process.exit(fails ? 1 : 0);
