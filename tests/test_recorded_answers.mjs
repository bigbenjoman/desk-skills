// suite: recorded answers (the person's answer to a park kept on its ticket, cause and subject with its evidence, and applied by the pass to the same park on the same evidence)
// layer: L2
// covers: desk/bin/recorded-answers.mjs desk/bin/answer.mjs desk/bin/digest.mjs
// answer.mjs runs as a process against fixture queues in scratch state; the module's reads in process.
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const B = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-recorded-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k) || k === 'CLAUDE_CODE_SESSION_ID') delete process.env[k];
const CONFIG = join(T, 'config.md');
writeFileSync(CONFIG, '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n');
mkdirSync(join(T, 'home'));
// answer.mjs runs queue.mjs from desk's bin: this checkout's.
mkdirSync(join(T, 'desk'));
symlinkSync(B, join(T, 'desk', 'bin'));
spawnSync('git', ['init', '-q', join(T, 'repo')]);
Object.assign(process.env, { HOME: join(T, 'home'), DESK_CONFIG: CONFIG, DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: join(T, 'cfg'), DESK_REPO_DIR: join(T, 'repo'), DESK_REPO_ROOT: join(T, 'repo') });

const R = await import('../desk/bin/recorded-answers.mjs');
const { ASK_BY_ENV } = await import('../desk/bin/ask-ledger.mjs');
const { renderPage } = await import('../desk/bin/digest.mjs');

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = JSON.stringify;
const write = (f, q) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, `${JSON.stringify(q, null, 2)}\n`); };

const SINCE = '2026-12-01T10:00:00.000Z';
const LATER = '2026-12-02T10:00:00.000Z';
const QUESTION = 'Which copy goes on the empty state, the short one or the long one?';
const park = (since, more = {}) => ({ kind: 'question', question: QUESTION, since, inputs: { 'copy-doc': 'v2' }, ...more });
let n = 0;
// A batch in its own scratch dir: its queue, with `key` parked on `p`, and its state beside it.
function batch(key, p) {
  const f = join(T, `b${++n}`, 'queue.json');
  write(f, { version: 1, batch: 'b', tickets: { [key]: { key, lane: 'A', state: 'parked', park: p } } });
  const state = join(dirname(f), 'state');
  mkdirSync(state, { recursive: true });
  const run = (args, env = {}) => spawnSync(process.execPath, [join(B, 'answer.mjs'), ...args], { cwd: join(T, 'repo'), encoding: 'utf8', env: { ...process.env, DESK_QUEUE: f, DESK_AUTOPILOT_STATE: state, ...env } });
  // The same ticket parked again, as a later worker parks it.
  const repark = (np) => { const q = JSON.parse(readFileSync(f, 'utf8')); q.tickets[key] = { ...q.tickets[key], state: 'parked', park: np }; write(f, q); };
  const brief = () => { const b = join(state, 'briefings', `${key}.md`); return existsSync(b) ? readFileSync(b, 'utf8') : ''; };
  const answers = () => Object.values(R.readRecorded(state).answers);
  return { f, state, run, repark, brief, answers };
}

// ---- AC1: the same ticket, cause and subject on the same evidence is answered by the pass ----
{
  const b = batch('RA-1', park(SINCE));
  const a = b.run(['RA-1', 'the short one']);
  const kept = b.answers();
  t('AC1 the person\'s answer to a park is kept on its ticket, cause and subject, with its evidence', j([a.status, kept.length, kept[0]?.answer, kept[0]?.evidence?.startsWith('inputs:')]), j([0, 1, 'the short one', true]));
  b.repark(park(LATER));
  const applied = b.run(['--apply', 'RA-1']);
  t('AC1 the same park again on the same evidence is answered with it', j([applied.status, (b.brief().match(/the short one/g) ?? []).length]), j([0, 2]));
  t('AC1 and it is marked applied on that evidence', b.answers()[0]?.applied?.length, 1);
  const again = b.run(['--apply', 'RA-1']);
  t('AC1 applied once on an evidence: the same park again is the person\'s', j([again.status, /applied once already/.test(again.stderr)]), j([11, true]));
  const decision = { id: 'r1', ticket: 'RA-1', category: 'engineering', question: QUESTION, chose: 'the short one', options: ['the short one', 'ask you again'], source: 'recorded-answer', rule: R.MODE_ROW, at: LATER };
  const page = renderPage({ slot: '2026-12-02T17:00', since: null, groups: [{ slug: 'a__b', questions: [], decisions: [decision] }], bin: '/bin' });
  t('AC1 the digest lists an applied answer under Taken for you, with its row', page.includes('### Taken for you') && page.includes('rule `apply-recorded-answers`') && !page.includes('### Decisions taken'), true);
}

// ---- AC2: changed evidence is not applied, and shows the earlier answer ----
{
  const b = batch('RA-2', park(SINCE));
  b.run(['RA-2', 'the long one']);
  const moved = park(LATER, { inputs: { 'copy-doc': 'v3' } });
  b.repark(moved);
  const r = b.run(['--apply', 'RA-2']);
  t('AC2 a park whose evidence changed is not answered with the earlier answer', j([r.status, /evidence has changed/.test(r.stderr), (b.brief().match(/the long one/g) ?? []).length]), j([11, true, 1]));
  const day = b.answers()[0]?.at?.slice(0, 10);
  t('AC2 and its line shows that earlier answer', R.earlierAnswerLine(b.state, { key: 'RA-2', park: moved }), `You answered this on ${day}: "the long one". Not applied: its evidence has changed since.`);
  t('AC2 a park with no inputs rests on its words: reworded, its evidence changes', R.evidenceOf({ question: QUESTION }) === R.evidenceOf({ question: `${QUESTION} Not reached: the PR` }), false);
}

// ---- AC3: never a never-default category or an ac-change ----
{
  const tk = (key, p) => ({ key, park: p });
  const st = join(T, 'ac3');
  const call = (category, more = {}) => ({ question: 'Which copy?', options: ['the short one', 'the long one'], chose: 'the short one', category, ...more });
  for (const [key, p] of [['M-1', park(SINCE, { recommends: call('money') })],
    ['M-2', { question: 'Raise the plan price to £12 or keep £10?', since: SINCE }],
    ['M-3', park(SINCE, { capability: 'ac-change' })],
    ['M-4', { question: 'post the comment below on ABC-9? awaiting approval', since: SINCE }],
    ['M-5', park(SINCE, { capability: 'deploy' })],
    ['M-6', park(SINCE, { gate: { mode: 'on', asked: true, why: 'it is a production deploy' } })],
    ['M-7', park(SINCE, { approve: { kind: 'jira-comment', target: 'ABC-9', body: 'Shipped.' } })],
    ['M-8', park(SINCE, { recommends: call('product') })],
    ['M-9', { question: 'Ben approved building the Grader image, but `ensure-grader-image.sh` is refused to this worker. Can you run it?', since: SINCE }]]) {
    R.recordAnswer(st, { ticket: key, park: p, text: 'yes', by: 'person', at: SINCE });
    t(`AC3 ${key}: an earlier answer is not applied`, R.matchRecorded(st, tk(key, { ...p, since: LATER }))?.verdict, 'blocked');
  }
  t('AC3 an ask category on the recommended call says which', R.neverApplies(park(SINCE, { recommends: { category: 'legal' } })), 'it is in the legal ask category, which is never answered by default');
  t('AC3 a step its worker cannot run says which, so a yes never makes it a session item by default',
    R.neverApplies({ question: 'Ben approved building the Grader image, but `ensure-grader-image.sh` is refused to this worker. Can you run it?' }),
    'it asks for a step its worker cannot run (ensure-grader-image.sh)');
  t('AC3 an ac-change park, named as AUTOPILOT_PARK_CAPABILITY names it, says so', R.neverApplies(park(SINCE, { capability: 'ac-change' })), 'it proposes changing the ticket\'s acceptance criteria');
  t('AC3 a park whose worker named no capability is not held by it', R.neverApplies(park(SINCE, { capability: 'none' })), null);
  t('AC3 one the ask gate puts to the person says so', R.neverApplies(park(SINCE, { gate: { asked: true, why: 'a deploy is always asked' } })), 'the ask gate puts it to you (a deploy is always asked)');
  t('AC3 a product call is never default', R.neverApplies(park(SINCE, { recommends: call('product') })), 'its product call is one desk never takes for you');
  t('AC3 an ask category named only in the answer still blocks it', R.neverApplies(park(SINCE), 'yes, refund the customer £40') != null, true);
}

// ---- the same key and evidence on another question is not this answer ----
{
  const st = join(T, 'other');
  const q1 = { question: 'PR #42 is red on its e2e job: rerun it or fix the selector first?', since: SINCE, inputs: { ticket: 'RA-9', 'pr-head': 'abc123' } };
  const q2 = { question: 'PR #42: keep the helper in utils or move it into the service?', since: LATER, inputs: { ticket: 'RA-9', 'pr-head': 'abc123' } };
  R.recordAnswer(st, { ticket: 'RA-9', park: q1, text: 'rerun it', by: 'person', at: SINCE });
  t('a different question on the same ticket, PR and inputs gets no recorded answer', R.matchRecorded(st, { key: 'RA-9', park: q2 }), null);
  t('nor a line showing it', R.earlierAnswerLine(st, { key: 'RA-9', park: q2 }), null);
  t('the question itself on the same inputs still applies', R.matchRecorded(st, { key: 'RA-9', park: { ...q1, since: LATER } })?.verdict, 'apply');
}

// ---- writes take the file's lock and leave no temporary file ----
{
  const st = join(T, 'lock');
  for (const k of ['L-1', 'L-2', 'L-3']) R.recordAnswer(st, { ticket: k, park: park(SINCE), text: k, by: 'person', at: SINCE });
  t('every answer recorded in turn is kept', Object.values(R.readRecorded(st).answers).map((a) => a.answer).sort().join(','), 'L-1,L-2,L-3');
  t('and the lock is let go', existsSync(`${R.recordedPath(st)}.lock`), false);
}

// ---- AC4: a decider take, a default and an applied answer are never kept as the person's ----
{
  const taken = batch('RA-4', { kind: 'question', question: 'Merge as foundation (recommended), or split?', since: SINCE });
  const r = taken.run(['--taken', 'RA-4', '{"question":"Merge as foundation, or split?","options":["Merge as foundation","Split"],"chose":"Merge as foundation","category":"scope"}']);
  t('AC4 a decider take is not kept as an answer', j([r.status, taken.answers().length]), j([0, 0]));
  const byDefault = batch('RA-5', park(SINCE));
  byDefault.run(['RA-5', 'the short one'], { [ASK_BY_ENV]: 'default' });
  t('AC4 nor is an answer taken by default', byDefault.answers().length, 0);
  const byDecider = batch('RA-6', park(SINCE));
  byDecider.run(['RA-6', 'the short one'], { [ASK_BY_ENV]: 'decider' });
  t('AC4 nor one the decider records through needs-you', byDecider.answers().length, 0);
  const notNow = batch('RA-7', park(SINCE));
  notNow.run(['RA-7', 'not now']);
  t('a "not now" answers nothing, so nothing is kept', notNow.answers().length, 0);
  t('a take is refused outright, whatever its by', R.recordAnswer(join(T, 'ac4'), { ticket: 'X-1', park: park(SINCE), text: 'go', by: 'decider' }), false);
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
