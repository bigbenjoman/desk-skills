// suite: decider takes a PR's recommended person's-call review gap (DS-1241)
// layer: L1
// Under config §3 autopilot-judgement yes, a pass's line about a PR whose review gaps are the person's
// call, each with a recommendation outside the ask categories, is taken for the person: recorded
// through needs-you record ... answer (a fake here) and logged as the decider's, a running worker left
// alone with the answer kept for the next one, taken once. desk-q lists what desk took. Scratch dirs only.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { unfinishedParkText } from '../desk/bin/batch-state.mjs';
import { deciderItems, presort, gapCall, takeGaps, readTakenGaps, gapTextWanted, withGapText } from '../desk/bin/decider.mjs';
import { tookForPerson } from '../desk/bin/decisions.mjs';
import { tookHead } from '../desk/bin/desk-q-model.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const REC = 'drop them from this ticket as the narrowing comment reads';
const line = (key, pr, gap) => `${key}: DRAFT — PR #${pr} stays draft: its code review left 1 requirement gap: ${gap}. Say how to settle it; a worker on the PR carries out your call.`;
const GAP = `PERSON'S CALL · AC3 "only the named routes" — two extra routes remain. Recommended: ${REC}`;
const items = (lines, tickets) => deciderItems({ waiting: lines }, { tickets });
const tk = (key, state) => ({ [key]: { key, state, lane: 'A', result: { pr: 1 } } });
const logged = (dir) => (existsSync(join(dir, 'decisions.jsonl')) ? readFileSync(join(dir, 'decisions.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// ---- gapCall: the recommendation, cut at the end of its sentence ----
const done = items([line('D1', 2037, GAP)], tk('D1', 'done'))[0];
const c = gapCall(done);
t('AC1 a tagged gap with a Recommended line is a call on its PR', c?.pr, 2037);
t('AC1 its answer is the recommendation alone, not the line\'s words after it', c?.answer, REC);
t('no PR named, no call', gapCall({ kind: 'waiting', text: `X: ${GAP}` }), null);
t('a park is not a PR line: its call is the session\'s', gapCall({ kind: 'parked', text: `PR #3 ${GAP}` }), null);
t('a gap with no recommendation is not taken (out of scope)', gapCall(items([line('N', 5, "PERSON'S CALL · AC2 — unclear which route")], tk('N', 'done'))[0]), null);
t('a recommendation to accept the gap is only the person\'s comment', gapCall(items([line('N', 5, "PERSON'S CALL · AC2 — it reads wider. Recommended: accept it as it stands")], tk('N', 'done'))[0]), null);
const two = items([`M: DRAFT — PR #9 stays draft: PERSON'S CALL · AC1 — a. Recommended: keep it; PERSON'S CALL · AC2 — b. Recommended: drop it`], tk('M', 'done'))[0];
t('two tagged gaps, each recommended, answer one line each', gapCall(two)?.answer, 'PERSON\'S CALL · AC1 — a: keep it\nPERSON\'S CALL · AC2 — b: drop it');
const half = items([`M: DRAFT — PR #9 stays draft: PERSON'S CALL · AC1 — a. Recommended: keep it; PERSON'S CALL · AC2 — b, no pick`], tk('M', 'done'))[0];
t('one of two tagged gaps without a recommendation: none is taken', gapCall(half), null);

// ---- a draft's line counts its gaps; needs-you's pr-kind item quotes them (the recorded issue-1974 item) ----
const DRAFT = 'issue-1974: DRAFT — PR #2037 stays draft: its review verdict at 1a2b3c4d5 is not clean (gaps=1). Settle its review gaps';
const PR_ITEM = { id: 'acme:issue-1974:pr', kind: 'pr', key: 'issue-1974', ticket: 'issue-1974',
  question: `PR #2037 is a draft, and its code review left 1 requirement gap: requirement gaps only you can settle: ${GAP}. Say how to settle them; a worker on the PR carries out your call.` };
const drafts = items([DRAFT], tk('issue-1974', 'running'));
t('a draft line that only counts its gaps is read from needs-you, under judgement yes', gapTextWanted(drafts, 'yes').length, 1);
t('and never without judgement yes', gapTextWanted(drafts, null).length, 0);
t('a line quoting its gap needs no read', gapTextWanted(items([line('G', 2037, GAP)], tk('G', 'running')), 'yes').length, 0);
t('a line naming no gaps needs no read', gapTextWanted(items(['R: worker running past its deadline with no progress for 46 min'], tk('R', 'running')), 'yes').length, 0);
withGapText(drafts, [{ ...PR_ITEM, key: 'other' }, { ...PR_ITEM, question: PR_ITEM.question.replace('#2037', '#9') }]);
t('another ticket\'s or another PR\'s item is not its text', drafts[0].gapText, undefined);
withGapText(drafts, [{ id: 'x', kind: 'parked', key: 'issue-1974', question: 'PR #2037 x' }, PR_ITEM]);
t('AC1 the pr-kind item for its ticket and PR gives the gap', gapCall(drafts[0])?.answer, REC);
t('AC1 its id and text stay the pass\'s line', `${drafts[0].text === DRAFT} ${drafts[0].id === items([DRAFT], tk('issue-1974', 'running'))[0].id}`, 'true true');
t('AC1 so a draft\'s recorded gap is taken', presort(drafts, null, { judgement: 'yes' }).take.length, 1);

// A recommendation needing a route §3 denies workers is the person's, as fix-tries.mjs takeableGap reads it for a fix try.
const dispatch = items([line('W', 7, "PERSON'S CALL · AC6 — the deploy never ran. Recommended: dispatch the deploy workflow")], tk('W', 'done'));
t('a gap whose recommendation needs a denied route (worker-workflow-dispatch not yes) is not taken', presort(dispatch, null, { judgement: 'yes', workerMay: () => false }).take.length, 0);
t('and is taken where §3 grants it', presort(dispatch, null, { judgement: 'yes', workerMay: () => true }).take.length, 1);

// ---- AC2: ask categories are handed on as now ----
for (const [cat, gap] of [
  ['money', "PERSON'S CALL · AC1 — the price shown differs. Recommended: show the lower price"],
  ['legal', "PERSON'S CALL · AC4 — the privacy notice is missing. Recommended: link the existing one"],
  ['production data or credentials', "PERSON'S CALL · AC2 — needs the production API key. Recommended: rotate it"],
  ['a fact only the person holds', "PERSON'S CALL · AC5 — the brand name is unset. Recommended: use Acme"],
]) {
  const r = presort(items([line('R', 7, gap)], tk('R', 'running')), null, { judgement: 'yes' });
  t(`AC2 a ${cat} gap is not taken`, r.take.length, 0);
  t(`AC2 a ${cat} gap on a running ticket is handed on as now`, r.hand[0]?.why.startsWith("R's worker is running"), true);
}

// ---- presort: only under judgement yes ----
const run = items([line('G', 2037, GAP)], tk('G', 'running'));
t('judgement unset: handed on as now', presort(run, null).hand.length, 1);
t('judgement ask: handed on as now', presort(run, null, { judgement: 'ask' }).hand.length, 1);
const yes = presort(run, null, { judgement: 'yes' });
t('AC1 judgement yes: taken, not handed on', `${yes.take.length} ${yes.hand.length} ${yes.ask.length}`, '1 0 0');
t('AC1 judgement yes: a done ticket\'s line is taken, not dropped', presort([done], null, { judgement: 'yes' }).take.length, 1);
const row = items([`${line('G', 2037, GAP)} (config §3 \`pr-merge-green\` is "ask")`], tk('G', 'done'));
t('a line naming a §3 row not yes is handed on first', presort(row, null, { judgement: 'yes' }).hand[0]?.why.startsWith('needs config §3 pr-merge-green'), true);

// ---- DS-1864 AC3: a park on a triage that did not finish is never the decider's to requeue ----
const unfinished = deciderItems({ parked: [{ key: 'V', question: unfinishedParkText('V') }] }, { tickets: { V: { key: 'V', state: 'parked', lane: 'A', park: { question: unfinishedParkText('V') } } } });
const uv = presort(unfinished, null, { judgement: 'yes' });
t('DS-1864 AC3 it is handed to the person, not asked of the session', `${uv.hand.length} ${uv.ask.length} ${uv.take.length} ${uv.hand[0]?.why.startsWith('its last triage did not finish')}`, '1 0 0 true');

// ---- AC1: recorded through needs-you record answer, and logged ----
let dir = scratch('gap-take-');
let calls = [];
const ok = (ticket, text) => { calls.push([ticket, text]); return { ok: true, out: `acme ${ticket}: posted on PR #2037, kept for its next worker and requeued; the next pass sends it to a worker on the PR.` }; };
let r = takeGaps(dir, presort([done], null, { judgement: 'yes' }).take, { record: ok, repo: 'acme/widgets' });
t('AC1 needs-you record is asked to answer with the recommendation', JSON.stringify(calls), JSON.stringify([['D1', REC]]));
t('AC1 nothing handed on', r.hand.length, 0);
t('AC1 the tick says what it took', /^decider: took for the person under autopilot-judgement: D1 PR #2037 review gap, "drop them/.test(r.lines[0]), true);
let d = logged(dir);
t('AC1 logged once, as the decider\'s', `${d.length} ${d[0]?.source} ${d[0]?.ticket}`, '1 decider D1');
t('AC1 the logged call chose the recommendation over leaving it to the person', `${d[0]?.chose} | ${d[0]?.options[1]} | ${d[0]?.category}`, `${REC} | leave the gap to the person | review`);
t('AC1 the logged call links its PR', d[0]?.pr, 'https://github.com/acme/widgets/pull/2037');
// Taken once: requeued, it waits; back and held on the same gap, it is the person's.
calls = [];
r = takeGaps(dir, presort(items([line('D1', 2037, GAP)], tk('D1', 'triaged')), null, { judgement: 'yes' }).take, { record: ok });
t('taken once: requeued and not yet worked, nothing more', `${calls.length} ${r.hand.length} ${r.lines.length}`, '0 0 0');
r = takeGaps(dir, presort([done], null, { judgement: 'yes' }).take, { record: ok });
t('taken once: still listed once its worker is done, it is handed to the person', `${calls.length} ${r.hand[0]?.why.includes('was taken once already on PR #2037')}`, '0 true');
t('taken once: logged no second time', logged(dir).length, 1);
// A re-review that words the same PR's gap or its recommendation afresh is the same call: not taken again.
const REWORDED = `PERSON'S CALL · AC3 "only the named routes" — the two routes are still there. Recommended: remove both routes from this ticket, as the narrowing comment says`;
calls = [];
r = takeGaps(dir, presort(items([line('D1', 2037, REWORDED)], tk('D1', 'done')), null, { judgement: 'yes' }).take, { record: ok });
t('F2 a reworded gap on the same PR after a take is handed to the person, not taken again', `${calls.length} ${r.lines.length} ${r.hand[0]?.why.includes(`("${REC}") was taken once already on PR #2037`)}`, '0 0 true');
t('F2 and logged no second time', logged(dir).length, 1);
r = takeGaps(dir, presort(items([line('D1', 2037, REWORDED)], tk('D1', 'triaged')), null, { judgement: 'yes' }).take, { record: ok });
t('F2 while its fix worker is still to run, nothing more', `${calls.length} ${r.hand.length} ${r.lines.length}`, '0 0 0');
t('F2 another PR on the ticket is its own call', presort(items([line('D1', 2040, REWORDED)], tk('D1', 'done')), null, { judgement: 'yes' }).take.length === 1
  && takeGaps(dir, presort(items([line('D1', 2040, REWORDED)], tk('D1', 'done')), null, { judgement: 'yes' }).take, { record: ok }).hand.length, 0);
// A refusal hands it on, logging nothing.
dir = scratch('gap-take-');
r = takeGaps(dir, presort([done], null, { judgement: 'yes' }).take, { record: () => ({ ok: false, out: 'acme D1: not posted on PR #2037 (gh: 502), so nothing was recorded.' }) });
t('a refused record is handed on with its reason', r.hand[0]?.why.endsWith('not posted on PR #2037 (gh: 502), so nothing was recorded.'), true);
t('and nothing is logged as taken', logged(dir).length, 0);
// A refusal is kept: needs-you posts on the PR before what can refuse it, so a retry each tick would post again.
let refusals = 0;
const refuse = () => { refusals++; return { ok: false, out: 'acme D1: posted on PR #2037, but the requeue was refused: D1 is lane C' }; };
dir = scratch('gap-take-');
r = takeGaps(dir, presort([done], null, { judgement: 'yes' }).take, { record: refuse });
const r2 = takeGaps(dir, presort([done], null, { judgement: 'yes' }).take, { record: refuse });
t('F1 a refused take is not tried again on the next tick: needs-you runs once', refusals, 1);
t('F1 the next tick hands it on with the refusal kept', r2.hand[0]?.why.includes('the requeue was refused: D1 is lane C'), true);
t('F1 the refusal is in the register, not applied', `${Object.values(readTakenGaps(dir))[0]?.applied} ${!!Object.values(readTakenGaps(dir))[0]?.refused}`, 'false true');
const r3 = takeGaps(dir, presort(items([line('D1', 2037, REWORDED)], tk('D1', 'done')), null, { judgement: 'yes' }).take, { record: refuse });
t('F1 nor once the gap is reworded', `${refusals} ${r3.hand.length}`, '1 1');

// ---- AC3: a running worker is left alone; the answer waits for the next one ----
dir = scratch('gap-take-');
calls = [];
r = takeGaps(dir, yes.take, { record: ok, repo: 'acme/widgets' });
t('AC3 with its worker running, needs-you is not run (no requeue, no stop)', calls.length, 0);
t('AC3 the tick says it is kept for the next worker and the running one left alone', r.lines[0]?.endsWith("kept in its briefing for the next worker on the PR, as G's worker is running and is left alone, and posted on the PR once no worker runs"), true);
const brief = existsSync(join(dir, 'briefings', 'G.md')) ? readFileSync(join(dir, 'briefings', 'G.md'), 'utf8') : '';
t('AC3 the answer is in its briefing, which the next worker on the PR reads', brief.includes(`${REC}\n\n(The recommended option on PR #2037's review gap marked the person's call, taken by the decider`), true);
t('AC3 logged as taken now', logged(dir).length, 1);
const kept = Object.values(readTakenGaps(dir))[0];
t('AC3 kept for the next worker, not yet recorded on the PR', `${kept?.ticket} ${kept?.pr} ${kept?.applied} ${kept?.answer}`, `G 2037 false ${REC}`);
r = takeGaps(dir, yes.take, { record: ok });
t('AC3 a later tick while it runs does nothing again', `${calls.length} ${r.lines.length} ${logged(dir).length} ${readFileSync(join(dir, 'briefings', 'G.md'), 'utf8').split(REC).length - 1}`, '0 0 1 1');
r = takeGaps(dir, presort(items([line('G', 2037, GAP)], tk('G', 'done')), null, { judgement: 'yes' }).take, { record: ok });
t('AC3 once the worker is done, the kept answer goes to the next worker on the PR', JSON.stringify(calls), JSON.stringify([['G', REC]]));
t('AC3 recorded on the PR, and logged no second time', `${Object.values(readTakenGaps(dir))[0]?.applied} ${logged(dir).length}`, 'true 1');
dir = scratch('gap-take-'); calls = [];
takeGaps(dir, yes.take, { record: ok, repo: 'acme/widgets' });
takeGaps(dir, presort(items([line('G', 2037, REWORDED)], tk('G', 'done')), null, { judgement: 'yes' }).take, { record: ok });
t('F2 an answer kept while its worker ran is recorded as kept, though the gap is reworded since', JSON.stringify(calls), JSON.stringify([['G', REC]]));

// ---- AC4: desk-q lists what desk took for the person ----
const now = Date.now();
const head = tookHead({ stateDir: dir }, now);
t('AC4 desk-q heads its list "Desk took for you"', head[0], 'Desk took for you (last 24 h) · 1');
t('AC4 with the ticket, its PR and the recommendation it took', head[1]?.startsWith(`  G · PR #2037 · took "${REC}" · PR #2037 review gap marked the person's call`), true);
const id = logged(dir)[0].id;
writeFileSync(join(dir, 'decisions.jsonl'), `${readFileSync(join(dir, 'decisions.jsonl'), 'utf8')}${JSON.stringify({ override_of: id, ticket: 'G', chose: 'leave it', at: new Date(now).toISOString() })}\n`
  + `${JSON.stringify({ id: 'w1', at: new Date(now).toISOString(), ticket: 'H', question: 'q', options: ['a', 'b'], chose: 'a', category: 'design', source: 'worker' })}\n`
  + `${JSON.stringify({ id: 'd2', at: new Date(now - 2 * 24 * 3600e3).toISOString(), ticket: 'J', question: 'q', options: ['a', 'b'], chose: 'a', category: 'review', source: 'decider' })}\n`);
t('AC4 a call the person overrode, a worker\'s own and one older than a day are not listed', tookForPerson(dir, now - 24 * 3600e3).length, 0);
t('AC4 with nothing taken, desk-q shows no heading', tookHead({ stateDir: dir }, now).length, 0);
t('AC4 a repo with no state folder shows none', tookHead({}, now).length, 0);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
